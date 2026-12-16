import type {
	PDFAnalysisState,
	PDFContentStep,
	PDFDictionary,
	PDFDocumentInterface,
	PDFObject,
	PDFPageAnalysis,
	PDFPageAnalyzerInterface,
	PDFPageAnalyzerOptions,
	PDFPageInterface,
	PDFPageMark,
	PDFPageProfile,
	PDFResolvedFont,
	PDFResourceBundle,
	PDFStream,
	PDFTextLayoutOptions,
	PDFTextPage,
} from '../types.js'
import { PDF_FORM_DEPTH_LIMIT, PDF_PAGE_EDGE_LIMIT, PDF_TEXT_INITIAL } from '../constants.js'
import {
	advancePDFAnalysis,
	applyPDFFormMatrix,
	checkPDFPageExtent,
	checkPDFSignal,
	collectPDFPathEdges,
	collectPDFTextBlocks,
	computePDFPageAnalysis,
	computePDFPageTransform,
	groupPDFContentTokens,
	readPDFContentTokens,
	readPDFFont,
	readPDFObject,
	resolvePDFTextLayout,
} from '../helpers.js'
import { isPDFDictionary, isPDFStream } from '../validators.js'

/**
 * Extracts a page's text in geometric reading order and profiles what the page draws.
 *
 * @remarks
 * Interprets the page's content streams, form XObjects included, in one pass on the first call to
 * `text` or `profile`, and shares that pass with every later call. The pass runs under the first
 * caller's signal; a pass that rejects or aborts stays settled on the instance, so create a fresh
 * analyzer to retry. Text boxes sit in upright top-left page points after the `/CropBox` origin and
 * the `/Rotate` turn. Construct through {@link createPDFPageAnalyzer}.
 *
 * @example
 * ```ts
 * const analyzer = new PDFPageAnalyzer(page)
 * renderPDFText(await analyzer.text()) // 'HELLO-PDF'
 * ```
 */
export class PDFPageAnalyzer implements PDFPageAnalyzerInterface {
	readonly #page: PDFPageInterface
	readonly #document: PDFDocumentInterface
	readonly #layout: Required<PDFTextLayoutOptions>
	readonly #fontCaches = new WeakMap<PDFDictionary, Map<string, PDFResolvedFont>>()
	readonly #xobjectCaches = new WeakMap<PDFDictionary, Map<string, PDFStream | null>>()
	readonly #formCache = new WeakMap<
		PDFStream,
		{
			readonly steps: readonly PDFContentStep[]
			readonly matrix: PDFObject
			readonly own: PDFObject
		}
	>()
	#pass: Promise<PDFPageAnalysis> | undefined = undefined

	/**
	 * Creates an analyzer for one page without reading it.
	 *
	 * @param page - Resolved PDF page handle
	 * @param options - Optional text layout thresholds
	 * @throws {@link PDFError} With `FORMAT` when a layout threshold is not a finite number of at least `0`
	 */
	constructor(page: PDFPageInterface, options?: PDFPageAnalyzerOptions) {
		this.#page = page
		this.#document = page.document
		this.#layout = resolvePDFTextLayout(options?.layout)
	}

	/**
	 * Extracts the page text as blocks in geometric reading order.
	 *
	 * @param signal - Optional abort signal cancelling reads and interpretation
	 * @returns The text page with its blocks and glyph counts
	 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
	 */
	async text(signal?: AbortSignal): Promise<PDFTextPage> {
		checkPDFSignal(signal, 'Extracting PDF page text')
		const { runs, edges, profile } = await this.#prepare(signal)
		const page = this.#page
		return {
			index: page.index,
			width: page.width,
			height: page.height,
			blocks: collectPDFTextBlocks(runs, this.#layout, edges),
			glyphs: profile.glyphs,
			unmapped: profile.unmapped,
		}
	}

	/**
	 * Profiles the glyphs, images, paths, and image coverage the page draws.
	 *
	 * @param signal - Optional abort signal cancelling reads and interpretation
	 * @returns The page profile
	 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
	 */
	async profile(signal?: AbortSignal): Promise<PDFPageProfile> {
		checkPDFSignal(signal, 'Profiling PDF page')
		const analysis = await this.#prepare(signal)
		return analysis.profile
	}

	// Interprets the page once and shares the result with every later call.
	#prepare(signal: AbortSignal | undefined): Promise<PDFPageAnalysis> {
		this.#pass ??= this.#analyzePage(signal)
		return this.#pass
	}

	// Reads the page content and resources and interprets them into text runs and a profile.
	async #analyzePage(signal: AbortSignal | undefined): Promise<PDFPageAnalysis> {
		const page = this.#page
		checkPDFPageExtent(page.width, page.height)
		const resources = await page.resources(signal)
		const content = await page.contents(signal)
		const start: PDFAnalysisState = {
			ctm: computePDFPageTransform(page.cropBox, page.rotate, page.width, page.height),
			stack: [],
			text: PDF_TEXT_INITIAL,
			marks: [],
		}
		const steps = groupPDFContentTokens(readPDFContentTokens(content))
		const marks = await this.#interpretSteps(
			steps,
			resources,
			start,
			0,
			{ remaining: PDF_PAGE_EDGE_LIMIT },
			signal,
		)
		return computePDFPageAnalysis(marks, page.width, page.height)
	}

	// Interprets parsed content steps and the form XObjects they invoke into marks, fetching only referenced fonts and XObjects.
	async #interpretSteps(
		steps: readonly PDFContentStep[],
		resources: PDFDictionary | undefined,
		start: PDFAnalysisState,
		depth: number,
		edgeBudget: { remaining: number },
		signal: AbortSignal | undefined,
	): Promise<readonly PDFPageMark[]> {
		if (depth > PDF_FORM_DEPTH_LIMIT) return []
		checkPDFSignal(signal, 'Analyzing PDF page content')
		const bundle = await this.#resolveReferencedResources(resources, steps, signal)
		const collected: PDFPageMark[] = []
		let current = start
		for (let idx = 0; idx < steps.length; idx += 1) {
			if ((idx & 1023) === 1023) checkPDFSignal(signal, 'Analyzing PDF page content')
			const step = steps[idx]
			if (step === undefined) continue
			current = advancePDFAnalysis(current, step, bundle)
			for (const mark of current.marks) {
				if (mark.category !== 'path') {
					collected.push(mark)
					continue
				}
				if (edgeBudget.remaining <= 0) {
					collected.push(mark)
					continue
				}
				const edges = collectPDFPathEdges(steps, idx, current.ctm)
				if (edges.length > 0) {
					const kept = edges.slice(0, edgeBudget.remaining)
					edgeBudget.remaining -= kept.length
					collected.push({ category: 'path', edges: kept })
				} else {
					collected.push(mark)
				}
			}
		}
		// Each mark is followed by the marks of the form it invokes, which keeps content stream order.
		const ordered: Array<readonly PDFPageMark[]> = []
		for (const mark of collected) {
			ordered.push([mark])
			if (mark.category !== 'form') continue
			const form = await this.#readForm(mark.stream, signal)
			ordered.push(
				await this.#interpretSteps(
					form.steps,
					isPDFDictionary(form.own) ? form.own : resources,
					{ ctm: applyPDFFormMatrix(mark.ctm, form.matrix), stack: [], text: mark.text, marks: [] },
					depth + 1,
					edgeBudget,
					signal,
				),
			)
		}
		return ordered.flat()
	}

	// Decodes, tokenizes, and caches a Form XObject stream along with its `/Matrix` and `/Resources` once per pass.
	async #readForm(
		stream: PDFStream,
		signal: AbortSignal | undefined,
	): Promise<{
		readonly steps: readonly PDFContentStep[]
		readonly matrix: PDFObject
		readonly own: PDFObject
	}> {
		const cached = this.#formCache.get(stream)
		if (cached !== undefined) return cached
		const matrix = await readPDFObject(this.#document, stream.dictionary.get('Matrix'), signal)
		const own = await readPDFObject(this.#document, stream.dictionary.get('Resources'), signal)
		const steps = groupPDFContentTokens(readPDFContentTokens(this.#document.decode(stream)))
		const entry = { steps, matrix, own }
		this.#formCache.set(stream, entry)
		return entry
	}

	// Resolves only the `/Font` (without embedded font programs) and `/XObject` entries referenced by `steps`.
	async #resolveReferencedResources(
		resources: PDFDictionary | undefined,
		steps: readonly PDFContentStep[],
		signal: AbortSignal | undefined,
	): Promise<PDFResourceBundle> {
		if (resources === undefined) {
			return { fonts: new Map(), xobjects: new Map(), states: new Map(), spaces: new Map() }
		}
		const usedFonts = new Set<string>()
		const usedXObjects = new Set<string>()
		for (const step of steps) {
			if (step.token.category !== 'operator') continue
			const op = step.token.value
			if (op === 'Tf' && step.operands.length >= 2) {
				const fontTok = step.operands.at(-2)
				if (fontTok?.category === 'name') usedFonts.add(fontTok.value)
			} else if (op === 'Do' && step.operands.length >= 1) {
				const nameTok = step.operands.at(-1)
				if (nameTok?.category === 'name') usedXObjects.add(nameTok.value)
			}
		}
		const existingFonts = this.#fontCaches.get(resources)
		const fontCache = existingFonts ?? new Map<string, PDFResolvedFont>()
		if (existingFonts === undefined) this.#fontCaches.set(resources, fontCache)
		const missingFonts = [...usedFonts].filter((name) => !fontCache.has(name))
		if (missingFonts.length > 0) {
			const fontDict = await readPDFObject(this.#document, resources.get('Font'), signal)
			if (isPDFDictionary(fontDict)) {
				for (const name of missingFonts) {
					const entry = await readPDFObject(this.#document, fontDict.get(name), signal)
					if (isPDFDictionary(entry)) {
						fontCache.set(name, await readPDFFont(this.#document, entry, undefined, signal))
					}
				}
			}
		}
		const existingXObjs = this.#xobjectCaches.get(resources)
		const xobjCache = existingXObjs ?? new Map<string, PDFStream | null>()
		if (existingXObjs === undefined) this.#xobjectCaches.set(resources, xobjCache)
		const missingXObjs = [...usedXObjects].filter((name) => !xobjCache.has(name))
		if (missingXObjs.length > 0) {
			const xobjDict = await readPDFObject(this.#document, resources.get('XObject'), signal)
			if (isPDFDictionary(xobjDict)) {
				for (const name of missingXObjs) {
					const entry = await readPDFObject(this.#document, xobjDict.get(name), signal)
					xobjCache.set(name, isPDFStream(entry) ? entry : null)
				}
			}
		}
		const xobjects = new Map<string, PDFStream>()
		for (const name of usedXObjects) {
			const stream = xobjCache.get(name)
			if (stream !== undefined && stream !== null) xobjects.set(name, stream)
		}
		return { fonts: fontCache, xobjects, states: new Map(), spaces: new Map() }
	}
}
