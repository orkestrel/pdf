import type {
	PDFAnalysisState,
	PDFDict,
	PDFDocumentInterface,
	PDFPageAnalysis,
	PDFPageAnalyzerInterface,
	PDFPageAnalyzerOptions,
	PDFPageInterface,
	PDFPageMark,
	PDFPageProfile,
	PDFResourceBundle,
	PDFTextLayoutOptions,
	PDFTextPage,
} from '../types.js'
import { isFiniteNumber } from '@orkestrel/contract'
import { PDF_MAX_FORM_DEPTH, PDF_TEXT_INITIAL } from '../constants.js'
import { PDFFontProgram } from '../fonts/PDFFontProgram.js'
import {
	advancePDFAnalysis,
	checkPDFSignal,
	collectPDFTextBlocks,
	computePDFPageAnalysis,
	computePDFPageTransform,
	groupPDFContentTokens,
	multiplyPDFMatrix,
	readPDFObject,
	readPDFResources,
	resolvePDFTextLayout,
} from '../helpers.js'
import { parsePDFContentTokens } from '../parsers.js'
import { isPDFDict } from '../validators.js'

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
	readonly #bundles = new WeakMap<PDFDict, Promise<PDFResourceBundle>>()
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
		const { runs, profile } = await this.#prepare(signal)
		const page = this.#page
		return {
			index: page.index,
			width: page.width,
			height: page.height,
			blocks: collectPDFTextBlocks(runs, this.#layout),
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
		const resources = await page.resources(signal)
		const content = await page.contents(signal)
		const start: PDFAnalysisState = {
			ctm: computePDFPageTransform(page.cropBox, page.rotate, page.width, page.height),
			stack: [],
			text: PDF_TEXT_INITIAL,
			marks: [],
		}
		const marks = await this.#interpretStream(content, resources, start, 0, signal)
		return computePDFPageAnalysis(marks, page.width, page.height)
	}

	// Interprets one content stream and the form XObjects it invokes into marks.
	async #interpretStream(
		bytes: Uint8Array,
		resources: PDFDict | undefined,
		start: PDFAnalysisState,
		depth: number,
		signal: AbortSignal | undefined,
	): Promise<readonly PDFPageMark[]> {
		if (depth > PDF_MAX_FORM_DEPTH) return []
		checkPDFSignal(signal, 'Analyzing PDF page content')
		const bundle = await this.#resolveResources(resources, signal)
		const states: PDFAnalysisState[] = []
		for (const step of groupPDFContentTokens(parsePDFContentTokens(bytes))) {
			states.push(advancePDFAnalysis(states.at(-1) ?? start, step, bundle))
		}
		const marks = states.flatMap((state) => state.marks)
		const nested: Array<readonly PDFPageMark[]> = []
		for (const mark of marks) {
			if (mark.category !== 'form') continue
			const matrix = mark.stream.dictionary.get('Matrix')
			const values =
				Array.isArray(matrix) && matrix.length === 6
					? matrix.map((value) => (isFiniteNumber(value) ? value : 0))
					: undefined
			const ctm =
				values === undefined
					? mark.ctm
					: multiplyPDFMatrix(mark.ctm, [
							values[0] ?? 1,
							values[1] ?? 0,
							values[2] ?? 0,
							values[3] ?? 1,
							values[4] ?? 0,
							values[5] ?? 0,
						])
			const own = await readPDFObject(
				this.#document,
				mark.stream.dictionary.get('Resources'),
				signal,
			)
			nested.push(
				await this.#interpretStream(
					this.#document.decode(mark.stream),
					isPDFDict(own) ? own : resources,
					{ ctm, stack: [], text: mark.text, marks: [] },
					depth + 1,
					signal,
				),
			)
		}
		return [...marks, ...nested.flat()]
	}

	// Reads a resource dictionary once per pass, so repeated forms reuse its fonts and images.
	#resolveResources(
		resources: PDFDict | undefined,
		signal: AbortSignal | undefined,
	): Promise<PDFResourceBundle> {
		const cached = resources === undefined ? undefined : this.#bundles.get(resources)
		if (cached !== undefined) return cached
		const bundle = readPDFResources(
			this.#document,
			resources,
			(bytes) => new PDFFontProgram(bytes),
			signal,
		)
		if (resources !== undefined) this.#bundles.set(resources, bundle)
		return bundle
	}
}
