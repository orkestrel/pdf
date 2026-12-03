import type {
	PDFColorSpace,
	PDFDict,
	PDFDocumentInterface,
	PDFFontEncoding,
	PDFFontProgramInterface,
	PDFObject,
	PDFResolvedFont,
	PDFResourceBundle,
} from './types.js'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	PDF_HELVETICA_WIDTHS,
	PDF_MACROMAN_UNICODE,
	PDF_STANDARD_ENCODING_NAMES,
	PDF_WINANSI_UNICODE,
} from './constants.js'
import { isPDFError } from './errors.js'
import { listPDFDifferences } from './helpers.js'
import {
	parsePDFCIDWidths,
	parsePDFColorSpace,
	parsePDFGlyphName,
	parsePDFToUnicodeCMap,
} from './parsers.js'
import { isPDFDict, isPDFName, isPDFRef, isPDFStream } from './validators.js'

/**
 * Reads an object through a document, resolving an indirect reference.
 *
 * @param document - Document that resolves indirect references
 * @param value - Direct object, indirect reference, or `undefined`
 * @param signal - Optional abort signal cancelling the read
 * @returns The resolved object, or `null` for `undefined`, `null`, or a free entry
 *
 * @example
 * ```ts
 * await readPDFObject(document, { category: 'ref', id: 5, generation: 0 }) // the stream object 5 holds
 * ```
 */
export async function readPDFObject(
	document: PDFDocumentInterface,
	value: PDFObject | undefined,
	signal?: AbortSignal,
): Promise<PDFObject> {
	if (value === undefined || value === null) return null
	return isPDFRef(value) ? document.resolve(value, signal) : value
}

/**
 * Resolves a simple font's `/Encoding` into code-to-glyph-name and code-to-Unicode tables.
 *
 * @remarks
 * Starts from the named base encoding (`MacRomanEncoding`, `StandardEncoding`, or
 * `WinAnsiEncoding`), from `fallback` when the font names none, or from `WinAnsiEncoding` when
 * neither exists, which includes an `/Encoding` dictionary without `/BaseEncoding`. A
 * `/Differences` array then replaces the entries it names: a name with no Unicode mapping under
 * {@link parsePDFGlyphName} removes the code's mapping, and a name whose code falls outside
 * `0..255` is dropped.
 *
 * @param encoding - Resolved `/Encoding` name or dictionary, or `undefined`
 * @param fallback - Built-in code-to-glyph-name encoding of the embedded font program
 * @returns The code-to-name and code-to-Unicode tables
 *
 * @example
 * ```ts
 * const differences = new Map([['Differences', [65, { category: 'name', value: 'uni20AC' }]]])
 * resolvePDFFontEncoding(differences).codeToUnicode.get(65) // 0x20AC
 * ```
 */
export function resolvePDFFontEncoding(
	encoding: PDFObject | undefined,
	fallback?: ReadonlyMap<number, string>,
): PDFFontEncoding {
	const baseEncoding = isPDFDict(encoding) ? encoding.get('BaseEncoding') : undefined
	const baseName = isPDFName(encoding)
		? encoding.value
		: isPDFName(baseEncoding)
			? baseEncoding.value
			: undefined
	const names: ReadonlyArray<readonly [code: number, name: string]> =
		baseName === 'StandardEncoding'
			? PDF_STANDARD_ENCODING_NAMES
			: baseName === 'MacRomanEncoding' || baseName === 'WinAnsiEncoding'
				? []
				: [...(fallback ?? [])]
	const table =
		baseName === 'MacRomanEncoding'
			? PDF_MACROMAN_UNICODE
			: baseName === 'WinAnsiEncoding' || (baseName === undefined && fallback === undefined)
				? PDF_WINANSI_UNICODE
				: []
	const differences = isPDFDict(encoding) ? encoding.get('Differences') : undefined
	const changes = Array.isArray(differences) ? listPDFDifferences(differences) : []
	const unicode: ReadonlyArray<readonly [code: number, point: number | undefined]> = [
		...table.flatMap((point, code) => (code < 256 ? [[code, point] as const] : [])),
		...names.map(([code, name]) => [code, parsePDFGlyphName(name)] as const),
		...changes.map(([code, name]) => [code, parsePDFGlyphName(name)] as const),
	]
	return {
		codeToName: new Map([...names, ...changes]),
		codeToUnicode: new Map(
			[...new Map(unicode)].flatMap(([code, point]) =>
				point === undefined ? [] : [[code, point] as const],
			),
		),
	}
}

/**
 * Reads the first embedded `/FontFile2`, `/FontFile3`, or `/FontFile` program a font descriptor names.
 *
 * @param document - Document that resolves and decodes the font file streams
 * @param descriptor - Resolved `/FontDescriptor` dictionary
 * @param load - Builds a font program from decoded font file bytes, throwing a `PDFError` with `UNSUPPORTED` for a format it cannot read
 * @param signal - Optional abort signal cancelling the reads
 * @returns The first program `load` accepts, or `undefined` when none does
 *
 * @example
 * ```ts
 * const program = await readPDFFontProgram(document, descriptor, (bytes) => new PDFFontProgram(bytes))
 * ```
 */
export async function readPDFFontProgram(
	document: PDFDocumentInterface,
	descriptor: PDFDict,
	load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface,
	signal?: AbortSignal,
): Promise<PDFFontProgramInterface | undefined> {
	for (const key of ['FontFile2', 'FontFile3', 'FontFile']) {
		const file = await readPDFObject(document, descriptor.get(key), signal)
		if (!isPDFStream(file)) continue
		const bytes = document.decode(file)
		try {
			return load(bytes)
		} catch (error) {
			if (!isPDFError(error) || error.code !== 'UNSUPPORTED') throw error
		}
	}
	return undefined
}

/**
 * Reads a font dictionary into its metrics, encoding, `/ToUnicode` map, and embedded program.
 *
 * @remarks
 * A `/Type0` font reads its first descendant's `/DW`, `/W`, `/CIDToGIDMap`, and descriptor; any
 * other font reads `/FirstChar`, `/Widths`, `/Encoding` through {@link resolvePDFFontEncoding},
 * and the descriptor's `/MissingWidth`, with the Helvetica widths as the Standard-14 fallback.
 *
 * @param document - Document that resolves and decodes the font's objects
 * @param dictionary - Resolved font dictionary
 * @param load - Builds a font program from decoded font file bytes, as {@link readPDFFontProgram} calls it
 * @param signal - Optional abort signal cancelling the reads
 * @returns The resolved font
 *
 * @example
 * ```ts
 * const font = await readPDFFont(document, dictionary, (bytes) => new PDFFontProgram(bytes))
 * font.composite // false
 * ```
 */
export async function readPDFFont(
	document: PDFDocumentInterface,
	dictionary: PDFDict,
	load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface,
	signal?: AbortSignal,
): Promise<PDFResolvedFont> {
	const subtype = dictionary.get('Subtype')
	const baseFontObject = dictionary.get('BaseFont')
	const baseFont = isPDFName(baseFontObject) ? baseFontObject.value : 'Helvetica'
	const toUnicodeObject = await readPDFObject(document, dictionary.get('ToUnicode'), signal)
	const toUnicode = isPDFStream(toUnicodeObject)
		? parsePDFToUnicodeCMap(document.decode(toUnicodeObject))
		: undefined
	const mapping = toUnicode === undefined ? {} : { toUnicode }
	if (isPDFName(subtype) && subtype.value === 'Type0') {
		const descendants = await readPDFObject(document, dictionary.get('DescendantFonts'), signal)
		const descendant = Array.isArray(descendants)
			? await readPDFObject(document, descendants[0], signal)
			: null
		if (!isPDFDict(descendant)) {
			return {
				composite: true,
				baseFont,
				defaultWidth: 1000,
				widths: new Map(),
				...mapping,
				codeToName: new Map(),
				codeToUnicode: new Map(),
			}
		}
		const defaultWidth = descendant.get('DW')
		const widths = parsePDFCIDWidths(await readPDFObject(document, descendant.get('W'), signal))
		const map = await readPDFObject(document, descendant.get('CIDToGIDMap'), signal)
		const descriptor = await readPDFObject(document, descendant.get('FontDescriptor'), signal)
		const program = isPDFDict(descriptor)
			? await readPDFFontProgram(document, descriptor, load, signal)
			: undefined
		return {
			composite: true,
			baseFont,
			defaultWidth: isFiniteNumber(defaultWidth) ? defaultWidth : 1000,
			widths,
			...mapping,
			codeToName: new Map(),
			codeToUnicode: new Map(),
			...(isPDFStream(map) ? { cidToGid: document.decode(map) } : {}),
			...(program === undefined ? {} : { program }),
		}
	}
	const firstChar = dictionary.get('FirstChar')
	const first = isFiniteNumber(firstChar) ? firstChar : 0
	const widths = await readPDFObject(document, dictionary.get('Widths'), signal)
	const descriptor = await readPDFObject(document, dictionary.get('FontDescriptor'), signal)
	const program = isPDFDict(descriptor)
		? await readPDFFontProgram(document, descriptor, load, signal)
		: undefined
	const encoding = await readPDFObject(document, dictionary.get('Encoding'), signal)
	const missingWidth = isPDFDict(descriptor) ? descriptor.get('MissingWidth') : undefined
	return {
		composite: false,
		baseFont,
		defaultWidth: isFiniteNumber(missingWidth) ? missingWidth : 500,
		widths: new Map(
			Array.isArray(widths)
				? widths.flatMap((width, index) =>
						isFiniteNumber(width) ? [[first + index, width] as const] : [],
					)
				: [],
		),
		...mapping,
		...resolvePDFFontEncoding(encoding === null ? undefined : encoding, program?.encoding),
		...(program === undefined ? {} : { program }),
		standardWidths: new Map(
			PDF_HELVETICA_WIDTHS.flatMap((width, code) => (code < 256 ? [[code, width] as const] : [])),
		),
	}
}

/**
 * Reads a color space object, resolving the references an `/Indexed` or `/ICCBased` space holds.
 *
 * @param document - Document that resolves references and decodes lookup and profile streams
 * @param value - Color space name, array, or reference
 * @param signal - Optional abort signal cancelling the reads
 * @returns The parsed space, with `rgb` for an unknown or absent value
 *
 * @example
 * ```ts
 * await readPDFColorSpace(document, { category: 'name', value: 'DeviceGray' }) // { category: 'gray' }
 * ```
 */
export async function readPDFColorSpace(
	document: PDFDocumentInterface,
	value: PDFObject | undefined,
	signal?: AbortSignal,
): Promise<PDFColorSpace> {
	const resolved = await readPDFObject(document, value, signal)
	if (Array.isArray(resolved) && resolved.length > 0 && isPDFName(resolved[0])) {
		const head = resolved[0].value
		if (head === 'Indexed' || head === 'I') {
			const base = await readPDFColorSpace(document, resolved[1], signal)
			const hival = isFiniteNumber(resolved[2])
				? Math.max(0, Math.min(255, Math.floor(resolved[2])))
				: 255
			const lookup = await readPDFObject(document, resolved[3], signal)
			return {
				category: 'indexed',
				base,
				hival,
				lookup:
					lookup instanceof Uint8Array
						? new Uint8Array(lookup)
						: isPDFStream(lookup)
							? document.decode(lookup)
							: new Uint8Array(0),
			}
		}
		if (head === 'ICCBased') {
			const profile = await readPDFObject(document, resolved[1], signal)
			if (isPDFStream(profile)) {
				const channels = profile.dictionary.get('N')
				return channels === 1
					? { category: 'gray' }
					: channels === 4
						? { category: 'cmyk' }
						: { category: 'rgb' }
			}
		}
	}
	return parsePDFColorSpace(resolved, (stream) => document.decode(stream))
}

/**
 * Reads a resource sub-dictionary such as `/Font` or `/XObject` into its resolved entries.
 *
 * @param document - Document that resolves the sub-dictionary and each entry
 * @param value - Sub-dictionary or reference to one
 * @param signal - Optional abort signal cancelling the reads
 * @returns The resource names with their resolved objects, in dictionary order; empty when `value` is no dictionary
 *
 * @example
 * ```ts
 * const fonts = await readPDFEntries(document, resources.get('Font'))
 * fonts[0]?.[0] // 'F1'
 * ```
 */
export async function readPDFEntries(
	document: PDFDocumentInterface,
	value: PDFObject | undefined,
	signal?: AbortSignal,
): Promise<ReadonlyArray<readonly [name: string, value: PDFObject]>> {
	const dictionary = await readPDFObject(document, value, signal)
	if (!isPDFDict(dictionary)) return []
	const entries: Array<readonly [name: string, value: PDFObject]> = []
	for (const [name, entry] of dictionary) {
		entries.push([name, await readPDFObject(document, entry, signal)])
	}
	return entries
}

/**
 * Reads the fonts, XObjects, graphics-state dictionaries, and color spaces one resource dictionary names.
 *
 * @param document - Document that resolves and decodes the resources
 * @param resources - Resolved `/Resources` dictionary, or `undefined` for none
 * @param load - Builds a font program from decoded font file bytes, as {@link readPDFFontProgram} calls it
 * @param signal - Optional abort signal cancelling the reads
 * @returns The resource bundle; empty maps when `resources` is `undefined`
 *
 * @example
 * ```ts
 * const bundle = await readPDFResources(document, await page.resources(), (bytes) => new PDFFontProgram(bytes))
 * bundle.fonts.has('F1') // true
 * ```
 */
export async function readPDFResources(
	document: PDFDocumentInterface,
	resources: PDFDict | undefined,
	load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface,
	signal?: AbortSignal,
): Promise<PDFResourceBundle> {
	const fontEntries = await readPDFEntries(document, resources?.get('Font'), signal)
	const fonts: Array<readonly [name: string, font: PDFResolvedFont]> = []
	for (const [name, entry] of fontEntries) {
		if (isPDFDict(entry)) fonts.push([name, await readPDFFont(document, entry, load, signal)])
	}
	const xobjects = await readPDFEntries(document, resources?.get('XObject'), signal)
	const states = await readPDFEntries(document, resources?.get('ExtGState'), signal)
	const spaceEntries = await readPDFEntries(document, resources?.get('ColorSpace'), signal)
	const spaces: Array<readonly [name: string, space: PDFColorSpace]> = []
	for (const [name, entry] of spaceEntries) {
		spaces.push([name, await readPDFColorSpace(document, entry, signal)])
	}
	return {
		fonts: new Map(fonts),
		xobjects: new Map(
			xobjects.flatMap(([name, entry]) => (isPDFStream(entry) ? [[name, entry] as const] : [])),
		),
		extGStates: new Map(
			states.flatMap(([name, entry]) => (isPDFDict(entry) ? [[name, entry] as const] : [])),
		),
		colorSpaces: new Map(spaces),
	}
}
