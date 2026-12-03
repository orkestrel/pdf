import type { PDFObject } from '@src/core'
import {
	createPDFDocument,
	isPDFDict,
	isPDFError,
	PDFError,
	PDFFontProgram,
	readPDFColorSpace,
	readPDFEntries,
	readPDFFont,
	readPDFFontProgram,
	readPDFObject,
	readPDFResources,
	resolvePDFFontEncoding,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildMinimalTrueTypeSFNT,
	buildPDFStreamObject,
	encodeASCIIBytes,
} from '../../setup.js'

// One page whose resources name a simple, an embedded TrueType, and a composite font, two
// XObjects, two graphics states, and three color spaces, for the resource readers.
const FONT_PDF = buildClassicPDF(
	[
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
		{
			id: 3,
			body: encodeASCIIBytes(
				'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 16 0 R /Contents 12 0 R >>',
			),
		},
		{
			id: 4,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 65 /Widths [700 650] /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [65 /uni20AC /g9 300 /A] >> >>',
			),
		},
		{
			id: 5,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /TrueType /BaseFont /Custom /FontDescriptor 13 0 R >>',
			),
		},
		{
			id: 6,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /Type0 /BaseFont /Wide /DescendantFonts [7 0 R] /ToUnicode 8 0 R >>',
			),
		},
		{
			id: 7,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /CIDFontType2 /DW 900 /W [1 [450]] /CIDToGIDMap 15 0 R >>',
			),
		},
		buildPDFStreamObject(
			8,
			'',
			encodeASCIIBytes('begincmap\n1 beginbfchar\n<0001> <0048>\nendbfchar\nendcmap'),
		),
		buildPDFStreamObject(
			9,
			'/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
			Uint8Array.of(0),
		),
		buildPDFStreamObject(
			10,
			'/Type /XObject /Subtype /Form /BBox [0 0 200 200]',
			encodeASCIIBytes('0 0 10 10 re f'),
		),
		buildPDFStreamObject(11, '/N 1', Uint8Array.of(0)),
		buildPDFStreamObject(12, '', encodeASCIIBytes('BT /F1 12 Tf 10 10 Td (AB) Tj ET')),
		{
			id: 13,
			body: encodeASCIIBytes(
				'<< /Type /FontDescriptor /FontName /Custom /MissingWidth 333 /FontFile2 14 0 R >>',
			),
		},
		buildPDFStreamObject(14, '', buildMinimalTrueTypeSFNT()),
		buildPDFStreamObject(15, '', Uint8Array.of(0, 0, 0, 5)),
		{
			id: 16,
			body: encodeASCIIBytes(
				'<< /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R /Bad 9 0 R >> /XObject << /Im1 9 0 R /Fm1 10 0 R /Odd 4 0 R >> /ExtGState << /G1 << /ca 0.5 >> /G2 9 0 R >> /ColorSpace << /CS1 [/Indexed /DeviceRGB 1 <000000FFFFFF>] /CS2 [/ICCBased 11 0 R] /CS3 /DeviceCMYK >> >>',
			),
		},
	],
	1,
)

describe('readPDFObject', () => {
	it('resolves a reference, keeps a direct value, and answers null for absence', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const stream = await readPDFObject(document, { category: 'ref', id: 12, generation: 0 })
		expect(stream !== null && typeof stream === 'object' && 'category' in stream).toBe(true)
		expect(await readPDFObject(document, 42)).toBe(42)
		expect(await readPDFObject(document, undefined)).toBeNull()
		expect(await readPDFObject(document, null)).toBeNull()
	})
})

describe('resolvePDFFontEncoding', () => {
	it('defaults to WinAnsiEncoding and reads the MacRoman and Standard base encodings', () => {
		const winAnsi = resolvePDFFontEncoding(undefined)
		expect(winAnsi.codeToUnicode.get(65)).toBe(65)
		expect(winAnsi.codeToUnicode.get(0x80)).toBe(0x20ac)
		expect(winAnsi.codeToName.size).toBe(0)
		const macRoman = resolvePDFFontEncoding({ category: 'name', value: 'MacRomanEncoding' })
		expect(macRoman.codeToUnicode.get(0x80)).toBe(0xc4)
		const standard = resolvePDFFontEncoding({ category: 'name', value: 'StandardEncoding' })
		expect(standard.codeToName.get(65)).toBe('A')
		expect(standard.codeToUnicode.get(39)).toBe(0x2019)
	})

	it('uses the program encoding without a base name and no WinAnsi table beside it', () => {
		const encoding = resolvePDFFontEncoding(undefined, new Map([[65, 'B']]))
		expect(encoding.codeToName.get(65)).toBe('B')
		expect(encoding.codeToUnicode.get(65)).toBe(66)
		expect(encoding.codeToUnicode.has(67)).toBe(false)
	})

	it('starts an /Encoding dictionary without /BaseEncoding from WinAnsiEncoding', () => {
		const bare = resolvePDFFontEncoding(new Map<string, PDFObject>())
		expect(bare.codeToUnicode.get(66)).toBe(66)
		expect(bare.codeToUnicode.get(0x80)).toBe(0x20ac)
		const differences = resolvePDFFontEncoding(
			new Map<string, PDFObject>([['Differences', [65, { category: 'name', value: 'Euro' }]]]),
		)
		expect(differences.codeToUnicode.get(65)).toBe(0x20ac)
		expect(differences.codeToUnicode.get(66)).toBe(66)
		expect(differences.codeToName.get(65)).toBe('Euro')
		const embedded = resolvePDFFontEncoding(
			new Map<string, PDFObject>([['Differences', [65, { category: 'name', value: 'Euro' }]]]),
			new Map([[66, 'C']]),
		)
		expect(embedded.codeToUnicode.get(66)).toBe(67)
		expect(embedded.codeToUnicode.has(67)).toBe(false)
	})

	it('applies /Differences over the base, removes unmapped names, and drops codes outside 0..255', () => {
		const encoding = resolvePDFFontEncoding(
			new Map<string, PDFObject>([
				['BaseEncoding', { category: 'name', value: 'WinAnsiEncoding' }],
				[
					'Differences',
					[
						65,
						{ category: 'name', value: 'uni20AC' },
						{ category: 'name', value: 'g9' },
						300,
						{ category: 'name', value: 'A' },
						-5,
						{ category: 'name', value: 'B' },
						1.7,
						{ category: 'name', value: 'one.oldstyle' },
					],
				],
			]),
		)
		expect(encoding.codeToUnicode.get(65)).toBe(0x20ac)
		expect(encoding.codeToName.get(66)).toBe('g9')
		expect(encoding.codeToUnicode.has(66)).toBe(false)
		expect(encoding.codeToUnicode.get(67)).toBe(67)
		expect(encoding.codeToName.has(300)).toBe(false)
		expect(encoding.codeToName.has(-5)).toBe(false)
		expect(encoding.codeToUnicode.get(1)).toBe(0x31)
	})
})

describe('PDF font and resource readers', () => {
	it('reads a simple font with /Widths, /Differences, and the Standard-14 width fallback', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const dictionary = await readPDFObject(document, { category: 'ref', id: 4, generation: 0 })
		if (!isPDFDict(dictionary)) throw new Error('Font 4 is no dictionary.')
		const font = await readPDFFont(document, dictionary, (bytes) => new PDFFontProgram(bytes))
		expect(font.composite).toBe(false)
		expect(font.baseFont).toBe('Helvetica')
		expect(font.defaultWidth).toBe(500)
		expect([...font.widths]).toStrictEqual([
			[65, 700],
			[66, 650],
		])
		expect(font.codeToUnicode.get(65)).toBe(0x20ac)
		expect(font.codeToUnicode.has(66)).toBe(false)
		expect(font.codeToName.has(300)).toBe(false)
		expect(font.standardWidths?.get(65)).toBe(667)
		expect(font.program).toBeUndefined()
	})

	it('reads an embedded TrueType program and a composite font with /W, /ToUnicode, and /CIDToGIDMap', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const trueType = await readPDFObject(document, { category: 'ref', id: 5, generation: 0 })
		const composite = await readPDFObject(document, { category: 'ref', id: 6, generation: 0 })
		if (!isPDFDict(trueType) || !isPDFDict(composite)) throw new Error('Fonts are no dictionaries.')
		const embedded = await readPDFFont(document, trueType, (bytes) => new PDFFontProgram(bytes))
		expect(embedded.program).toBeInstanceOf(PDFFontProgram)
		expect(embedded.defaultWidth).toBe(333)
		const wide = await readPDFFont(document, composite, (bytes) => new PDFFontProgram(bytes))
		expect(wide.composite).toBe(true)
		expect(wide.defaultWidth).toBe(900)
		expect(wide.widths.get(1)).toBe(450)
		expect(wide.toUnicode?.get(1)).toBe('H')
		expect(wide.cidToGid).toStrictEqual(Uint8Array.of(0, 0, 0, 5))
		const orphan = await readPDFFont(
			document,
			new Map<string, PDFObject>([['Subtype', { category: 'name', value: 'Type0' }]]),
			(bytes) => new PDFFontProgram(bytes),
		)
		expect(orphan.composite).toBe(true)
		expect(orphan.defaultWidth).toBe(1000)
		expect(orphan.widths.size).toBe(0)
	})

	it('skips a program the loader refuses as UNSUPPORTED and rethrows any other refusal', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const descriptor = await readPDFObject(document, { category: 'ref', id: 13, generation: 0 })
		if (!isPDFDict(descriptor)) throw new Error('Descriptor 13 is no dictionary.')
		const skipped = await readPDFFontProgram(document, descriptor, () => {
			throw new PDFError('Unknown font format.', { code: 'UNSUPPORTED' })
		})
		expect(skipped).toBeUndefined()
		const refused = await readPDFFontProgram(document, descriptor, () => {
			throw new PDFError('Broken font table.', { code: 'FORMAT' })
		}).catch((error: unknown) => error)
		expect(isPDFError(refused) ? refused.code : undefined).toBe('FORMAT')
		expect(
			await readPDFFontProgram(document, new Map(), () => new PDFFontProgram(Uint8Array.of())),
		).toBeUndefined()
	})

	it('reads color spaces through references for /Indexed and /ICCBased arrays', async () => {
		const document = await createPDFDocument(FONT_PDF)
		expect(await readPDFEntries(document, undefined)).toStrictEqual([])
		expect(await readPDFEntries(document, 7)).toStrictEqual([])
		const resources = await readPDFObject(document, { category: 'ref', id: 16, generation: 0 })
		if (!isPDFDict(resources)) throw new Error('Resources 16 are no dictionary.')
		const spaces = await readPDFEntries(document, resources.get('ColorSpace'))
		expect(spaces.map(([name]) => name)).toStrictEqual(['CS1', 'CS2', 'CS3'])
		const indexed = await readPDFColorSpace(document, spaces[0]?.[1])
		expect(
			indexed.category === 'indexed' ? [indexed.hival, indexed.lookup.length] : [],
		).toStrictEqual([1, 6])
		expect(await readPDFColorSpace(document, spaces[1]?.[1])).toStrictEqual({ category: 'gray' })
		expect(await readPDFColorSpace(document, spaces[2]?.[1])).toStrictEqual({ category: 'cmyk' })
		expect(await readPDFColorSpace(document, undefined)).toStrictEqual({ category: 'rgb' })
	})

	it('reads a resource bundle keeping only fonts, streams, and dictionaries of the right kind', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const page = await document.page(0)
		const bundle = await readPDFResources(
			document,
			await page.resources(),
			(bytes) => new PDFFontProgram(bytes),
		)
		expect([...bundle.fonts.keys()]).toStrictEqual(['F1', 'F2', 'F3'])
		expect([...bundle.xobjects.keys()]).toStrictEqual(['Im1', 'Fm1'])
		expect([...bundle.extGStates.keys()]).toStrictEqual(['G1'])
		expect([...bundle.colorSpaces.keys()]).toStrictEqual(['CS1', 'CS2', 'CS3'])
		const empty = await readPDFResources(document, undefined, (bytes) => new PDFFontProgram(bytes))
		expect([empty.fonts.size, empty.xobjects.size, empty.colorSpaces.size]).toStrictEqual([0, 0, 0])
	})
})
