import { createRecorder } from '@orkestrel/test'
import {
	createPDFDocument,
	createPDFPageAnalyzer,
	inferPDFPageCategory,
	isPDFError,
	isPDFTextPage,
	PDF_FORM_DEPTH_LIMIT,
	PDFPageAnalyzer,
	renderPDFMarkdown,
	renderPDFText,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildMinimalGrayJPEG,
	buildPDFStreamObject,
	buildSimpleBlankPDF,
	captureThrown,
	encodeASCIIBytes,
} from '../../../setup.js'

// One document of pages sharing one resource dictionary: rotated pages, two columns under a
// heading, a scan with and without an invisible OCR layer, forms, unmapped codes, and an inline image.
const PAGES = [
	{
		entries: '/MediaBox [0 0 300 200] /CropBox [50 20 250 180] /Rotate 90',
		content: 'q 0 1 -1 0 80 40 cm BT /F1 10 Tf 0 0 Td (Top) Tj 0 -14 Td (Next) Tj ET Q',
	},
	{
		entries: '/MediaBox [0 0 300 200] /CropBox [50 20 250 180] /Rotate 270',
		content: 'q 0 -1 1 0 220 160 cm BT /F1 10 Tf 0 0 Td (Top) Tj 0 -14 Td (Next) Tj ET Q',
	},
	{
		entries: '/MediaBox [0 0 612 792]',
		content:
			'BT /F1 18 Tf 72 720 Td (Quarterly Report Summary For All Regions) Tj ET BT /F1 10 Tf 72 680 Td (Left alpha one) Tj 0 -14 Td (Left alpha two) Tj 0 -66 Td (Left beta one) Tj ET BT /F1 10 Tf 320 680 Td (Right gamma one) Tj 0 -14 Td (Right gamma two) Tj 0 -66 Td (Right delta one) Tj ET',
	},
	{
		entries: '/MediaBox [0 0 200 200]',
		content:
			'q 200 0 0 200 0 0 cm /Im1 Do Q BT 3 Tr /F1 12 Tf 10 100 Td (SCANNED TEXT OVERLAY) Tj ET',
	},
	{
		entries: '/MediaBox [0 0 200 200]',
		content:
			'q 200 0 0 200 0 0 cm /Im1 Do Q BT 0 Tr /F1 12 Tf 10 100 Td (SCANNED TEXT OVERLAY) Tj ET',
	},
	{ entries: '/MediaBox [0 0 200 200]', content: '/Fm1 Do' },
	{ entries: '/MediaBox [0 0 200 200]', content: '/Loop Do' },
	{ entries: '/MediaBox [0 0 200 200]', content: 'BT /F2 10 Tf <00010002> Tj ET' },
	{
		entries: '/MediaBox [0 0 200 200]',
		content: 'q 100 0 0 200 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID A\nEI Q',
	},
	{
		entries: '/MediaBox [0 0 200 200]',
		content: 'BT /F1 10 Tf 0 0 Td (A) Tj ET /Fm2 Do BT /F1 10 Tf 0 0 Td (C) Tj ET',
	},
	{ entries: '/MediaBox [0 0 200 200]', content: '/Fm3 Do' },
] as const
const ANALYZER_PDF = buildClassicPDF(
	[
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{
			id: 2,
			body: encodeASCIIBytes(
				`<< /Type /Pages /Kids [${PAGES.map((_, index) => `${20 + index * 2} 0 R`).join(' ')}] /Count ${PAGES.length} >>`,
			),
		},
		{
			id: 5,
			body: encodeASCIIBytes(
				'<< /Font << /F1 6 0 R /F2 7 0 R >> /XObject << /Im1 8 0 R /Fm1 9 0 R /Loop 10 0 R /Fm2 12 0 R /Fm3 13 0 R >> >>',
			),
		},
		{ id: 11, body: encodeASCIIBytes('[1 0 0 1 30 0]') },
		buildPDFStreamObject(
			12,
			'/Type /XObject /Subtype /Form /BBox [0 0 100 100]',
			encodeASCIIBytes('BT /F1 10 Tf 0 0 Td (B) Tj ET'),
		),
		buildPDFStreamObject(
			13,
			'/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Matrix 11 0 R',
			encodeASCIIBytes('BT /F1 10 Tf 0 0 Td (Moved) Tj ET'),
		),
		{ id: 6, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
		{
			id: 7,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /Type0 /BaseFont /Wide /DescendantFonts [<< /Subtype /CIDFontType2 /DW 500 >>] >>',
			),
		},
		buildPDFStreamObject(
			8,
			'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
			buildMinimalGrayJPEG(),
		),
		buildPDFStreamObject(
			9,
			'/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Matrix [1 0 0 1 10 10]',
			encodeASCIIBytes('BT /F1 10 Tf 0 0 Td (Inside) Tj ET 0 0 5 5 re f'),
		),
		buildPDFStreamObject(
			10,
			'/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /XObject << /Loop 10 0 R >> >>',
			encodeASCIIBytes('/Loop Do 0 0 1 1 re f'),
		),
		...PAGES.flatMap((page, index) => [
			{
				id: 20 + index * 2,
				body: encodeASCIIBytes(
					`<< /Type /Page /Parent 2 0 R ${page.entries} /Resources 5 0 R /Contents ${21 + index * 2} 0 R >>`,
				),
			},
			buildPDFStreamObject(21 + index * 2, '', encodeASCIIBytes(page.content)),
		]),
	],
	1,
)

describe('PDFPageAnalyzer', () => {
	it('extracts text with its box in upright top-left page points', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const text = await new PDFPageAnalyzer(page).text()
		expect([text.index, text.width, text.height, text.glyphs, text.unmapped]).toStrictEqual([
			0, 612, 792, 9, 0,
		])
		expect(text.blocks.map((block) => block.lines)).toStrictEqual([['HELLO-PDF']])
		const [x0, y0, , y1] = text.blocks[0]?.box ?? []
		expect(x0).toBeCloseTo(72)
		expect(y0).toBeCloseTo(77.6)
		expect(y1).toBeCloseTo(95.6)
		expect(renderPDFText(text)).toBe('HELLO-PDF')
	})

	it('maps a Rotate 90 and a Rotate 270 page with a non-zero CropBox origin into upright points', async () => {
		const document = await createPDFDocument(ANALYZER_PDF)
		for (const index of [0, 1]) {
			const text = await createPDFPageAnalyzer(await document.page(index)).text()
			expect([text.width, text.height]).toStrictEqual([160, 200])
			expect(renderPDFText(text)).toBe('Top\nNext')
			const [x0, y0, x1, y1] = text.blocks[0]?.box ?? []
			expect(x0).toBeCloseTo(20)
			expect(y0).toBeCloseTo(22)
			expect(x1).toBeCloseTo(40.56)
			expect(y1).toBeCloseTo(46)
		}
	})

	it('reads a full-width heading first and each column to its end, without interleaving', async () => {
		const document = await createPDFDocument(ANALYZER_PDF)
		const text = await createPDFPageAnalyzer(await document.page(2)).text()
		expect(renderPDFText(text)).toBe(
			'Quarterly Report Summary For All Regions\n\nLeft alpha one\nLeft alpha two\n\nLeft beta one\n\nRight gamma one\nRight gamma two\n\nRight delta one',
		)
		const merged = await createPDFPageAnalyzer(await document.page(2), {
			layout: { gutter: 1000 },
		}).text()
		expect(renderPDFText(merged)).toMatch(/Left alpha one {2,}Right gamma one/u)
	})

	it('profiles an invisible OCR layer over a scanned image as a scanned page', async () => {
		const document = await createPDFDocument(ANALYZER_PDF)
		const analyzer = createPDFPageAnalyzer(await document.page(3))
		const profile = await analyzer.profile()
		expect(profile).toStrictEqual({
			glyphs: 20,
			unmapped: 0,
			hidden: 20,
			images: 1,
			paths: 0,
			coverage: 1,
		})
		expect(inferPDFPageCategory(profile)).toBe('scanned')
		expect(renderPDFText(await analyzer.text())).toBe('SCANNED TEXT OVERLAY')
		const visible = await createPDFPageAnalyzer(await document.page(4)).profile()
		expect(visible.hidden).toBe(0)
		expect(inferPDFPageCategory(visible)).toBe('mixed')
	})

	it('reads text and paths inside a form XObject and stops a self-invoking form at the depth cap', async () => {
		const document = await createPDFDocument(ANALYZER_PDF)
		const form = createPDFPageAnalyzer(await document.page(5))
		expect(renderPDFText(await form.text())).toBe('Inside')
		const profile = await form.profile()
		expect([profile.glyphs, profile.paths]).toStrictEqual([6, 1])
		const box = (await form.text()).blocks[0]?.box
		expect(box?.[0]).toBeCloseTo(10)
		const loop = await createPDFPageAnalyzer(await document.page(6)).profile()
		expect(loop.paths).toBe(PDF_FORM_DEPTH_LIMIT)
	})

	it('keeps content stream order across a form XObject and reads an indirect /Matrix', async () => {
		const document = await createPDFDocument(ANALYZER_PDF)
		// Three glyphs at one position: only the mark order separates them, so the text reads in stream order.
		const ordered = await createPDFPageAnalyzer(await document.page(9)).text()
		expect(renderPDFText(ordered)).toBe('ABC')
		const moved = await createPDFPageAnalyzer(await document.page(10)).text()
		expect(renderPDFText(moved)).toBe('Moved')
		expect(moved.blocks[0]?.box[0]).toBeCloseTo(30)
	})

	it('refuses a page without a positive extent with FORMAT', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const flat = createPDFPageAnalyzer({
			index: page.index,
			number: page.number,
			reference: page.reference,
			mediaBox: page.mediaBox,
			cropBox: page.cropBox,
			width: 0,
			height: page.height,
			rotate: page.rotate,
			dictionary: page.dictionary,
			document: page.document,
			resources: (signal) => page.resources(signal),
			contents: (signal) => page.contents(signal),
		})
		const refused = await flat.profile().catch((error: unknown) => error)
		expect(isPDFError(refused) ? refused.code : undefined).toBe('FORMAT')
	})

	it('counts unmapped composite codes and an inline image half covering the page', async () => {
		const document = await createPDFDocument(ANALYZER_PDF)
		const wide = await createPDFPageAnalyzer(await document.page(7)).text()
		expect([wide.glyphs, wide.unmapped, wide.blocks.length]).toStrictEqual([2, 2, 0])
		const inline = await createPDFPageAnalyzer(await document.page(8)).profile()
		expect([inline.images, inline.coverage]).toStrictEqual([1, 0.5])
		expect(inferPDFPageCategory(inline)).toBe('scanned')
	})

	it('shares one interpretation pass between text and profile and reads nothing at construction', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const recorder = createRecorder<[]>()
		const analyzer = createPDFPageAnalyzer({
			index: page.index,
			number: page.number,
			reference: page.reference,
			mediaBox: page.mediaBox,
			cropBox: page.cropBox,
			width: page.width,
			height: page.height,
			rotate: page.rotate,
			dictionary: page.dictionary,
			document: page.document,
			resources: (signal) => page.resources(signal),
			contents: (signal) => {
				recorder.handler()
				return page.contents(signal)
			},
		})
		expect(recorder.count).toBe(0)
		const [text, profile] = await Promise.all([analyzer.text(), analyzer.profile()])
		expect(renderPDFText(text)).toBe('HELLO-PDF')
		expect(profile.glyphs).toBe(9)
		expect(await analyzer.profile()).toBe(profile)
		await analyzer.text()
		expect(recorder.count).toBe(1)
	})

	it('refuses an aborted signal before the pass starts and keeps an aborted pass settled', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const early = new PDFPageAnalyzer(page)
		const refused = await early.text(AbortSignal.abort()).catch((error: unknown) => error)
		expect(isPDFError(refused) ? refused.code : undefined).toBe('ABORT')
		expect((await early.profile()).glyphs).toBe(9)

		const controller = new AbortController()
		const late = new PDFPageAnalyzer(page)
		const pending = late.text(controller.signal)
		controller.abort()
		const aborted = await pending.catch((error: unknown) => error)
		expect(isPDFError(aborted) ? aborted.code : undefined).toBe('ABORT')
		const settled = await late.profile().catch((error: unknown) => error)
		expect(settled).toBe(aborted)
		expect((await new PDFPageAnalyzer(page).profile()).glyphs).toBe(9)
	})

	it('refuses an invalid layout threshold with FORMAT at construction', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const thrown = captureThrown(() => createPDFPageAnalyzer(page, { layout: { word: -1 } }))
		expect(isPDFError(thrown) ? thrown.code : undefined).toBe('FORMAT')
	})

	it('preserves tight-font spaces, keeps Tc tracked headings intact, separates drop-cap lines, excludes off-crop glyphs, and skips unused font/xobject streams', async () => {
		// Font F1 has a narrow space width (80/1000 = 0.08 em < 0.15 em default word threshold) and an unused FontFile2 stream.
		const widths = Array.from({ length: 96 }, (_, idx) => (idx === 0 ? 80 : 600)).join(' ')
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 9 0 R 11 0 R] /Count 3 >>') },
				// Page 0: tight-font explicit space + Tc tracked heading + unused FontFile2 & unused XObject.
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> /XObject << /Unused 7 0 R >> >> /Contents 8 0 R >>',
					),
				},
				{
					id: 4,
					body: encodeASCIIBytes(
						`<< /Type /Font /Subtype /TrueType /BaseFont /Tight /FirstChar 32 /LastChar 127 /Widths [${widths}] /Encoding /WinAnsiEncoding /FontDescriptor 5 0 R >>`,
					),
				},
				{
					id: 5,
					body: encodeASCIIBytes('<< /Type /FontDescriptor /FontName /Tight /FontFile2 6 0 R >>'),
				},
				buildPDFStreamObject(6, '', new Uint8Array(32_768).fill(65)),
				buildPDFStreamObject(
					7,
					'/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8',
					new Uint8Array(64 * 64 * 3).fill(128),
				),
				buildPDFStreamObject(
					8,
					'',
					encodeASCIIBytes(
						'BT /F1 12 Tf 20 160 Td (Hello world) Tj 0 -30 Td 3 Tc (ANNUAL REPORT) Tj ET',
					),
				),
				// Page 1: 36pt drop cap spanning three 10pt body lines.
				{
					id: 9,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 10 0 R >>',
					),
				},
				buildPDFStreamObject(
					10,
					'',
					encodeASCIIBytes(
						'BT /F1 36 Tf 1 0 0 1 20 128 Tm (T) Tj /F1 10 Tf 1 0 0 1 50 150 Tm (he quick) Tj 0 -12 Td (brown fox) Tj 0 -12 Td (jumps over) Tj ET',
					),
				),
				// Page 2: off-crop glyph outside /CropBox [50 50 200 150] plus in-crop visible and Tr 3 OCR text.
				{
					id: 11,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /CropBox [50 50 200 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 12 0 R >>',
					),
				},
				buildPDFStreamObject(
					12,
					'',
					encodeASCIIBytes(
						'BT /F1 10 Tf 1 0 0 1 5 100 Tm (OUTSIDE) Tj 1 0 0 1 60 100 Tm (INSIDE) Tj 3 Tr 0 -14 Td (OCR) Tj ET',
					),
				),
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const p0 = await doc.page(0)
		const bytesBefore = doc.reads.bytes
		const t0 = await createPDFPageAnalyzer(p0).text()
		// Unused 32 KiB FontFile2 and 12 KiB image XObject must NOT be fetched by text().
		expect(doc.reads.bytes - bytesBefore).toBeLessThan(8192)
		expect(renderPDFText(t0)).toBe('Hello world\n\nANNUAL REPORT')

		const t1 = await createPDFPageAnalyzer(await doc.page(1)).text()
		const lines1 = t1.blocks.flatMap((block) => block.lines)
		expect(lines1.some((line) => line.includes('he quick'))).toBe(true)
		expect(lines1.some((line) => line.includes('brown fox'))).toBe(true)
		expect(lines1.some((line) => line.includes('jumps over'))).toBe(true)
		expect(lines1.some((line) => line.includes('he quick') && line.includes('brown fox'))).toBe(
			false,
		)

		const a2 = createPDFPageAnalyzer(await doc.page(2))
		const t2 = await a2.text()
		const prof2 = await a2.profile()
		expect(renderPDFText(t2)).toBe('INSIDE\nOCR')
		expect(renderPDFText(t2)).not.toContain('OUTSIDE')
		// Only INSIDE (6) + OCR (3) = 9 glyphs inside crop box; hidden = 3.
		expect(prof2.glyphs).toBe(9)
		expect(prof2.hidden).toBe(3)
	})

	it('preserves column gutters and outline indentation across itemized tables, form grids, and nested lists', async () => {
		const pageStream = [
			'BT /F1 14 Tf 72 740 Td (Berth Manifest) Tj ET',
			'BT /F1 11 Tf 72 718 Td (Serial 10482) Tj ET',
			'BT /F1 11 Tf 72 694 Td (Reference) Tj ET',
			'BT /F1 11 Tf 130 694 Td (Field label) Tj ET',
			'BT /F1 11 Tf 360 694 Td (Value) Tj ET',
			'BT /F1 11 Tf 450 694 Td (Unit) Tj ET',
			'BT /F1 11 Tf 72 672 Td (RF-A) Tj ET',
			'BT /F1 11 Tf 130 672 Td (Gross weight) Tj ET',
			'BT /F1 11 Tf 360 672 Td (42) Tj ET',
			'BT /F1 11 Tf 450 672 Td (tonnes) Tj ET',
			'BT /F1 11 Tf 72 652 Td (RF-B) Tj ET',
			'BT /F1 11 Tf 130 652 Td (Crew count) Tj ET',
			'BT /F1 11 Tf 360 652 Td (8) Tj ET',
			'BT /F1 11 Tf 72 600 Td (Inspection notes) Tj ET',
			'BT /F1 11 Tf 84 582 Td (- Hull check: 4) Tj ET',
			'BT /F1 11 Tf 96 568 Td ((a) Valve pressure: 120) Tj ET',
		].join('\n')
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				{ id: 4, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
				buildPDFStreamObject(5, '', encodeASCIIBytes(pageStream)),
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const textPage = await createPDFPageAnalyzer(await doc.page(0)).text()
		const tableBlock = textPage.blocks.find((block) => block.rows !== undefined)
		expect(tableBlock?.rows).toStrictEqual([
			['Reference', 'Field label', 'Value', 'Unit'],
			['RF-A', 'Gross weight', '42', 'tonnes'],
			['RF-B', 'Crew count', '8', ''],
		])
		const extracted = renderPDFText(textPage)
		const lines = extracted.split('\n')
		const header = lines.find((line) => line.startsWith('Reference'))
		const rowA = lines.find((line) => line.startsWith('RF-A'))
		const rowB = lines.find((line) => line.startsWith('RF-B'))
		expect(header).toMatch(/^Reference {2,}Field label {2,}Value {2,}Unit$/u)
		expect(rowA).toMatch(/^RF-A {2,}Gross weight {2,}42 {2,}tonnes$/u)
		expect(rowB).toMatch(/^RF-B {2,}Crew count {2,}8$/u)
		expect(header?.indexOf('Field label')).toBe(rowA?.indexOf('Gross weight'))
		expect(header?.indexOf('Value')).toBe(rowB?.indexOf('8'))
		expect(lines).toContain('  - Hull check: 4')
		expect(lines).toContain('    (a) Valve pressure: 120')
	})

	it('extracts Form XObject ruled tables with filled rules, ignores W n clips, and places 90-degree margin banners after upright blocks', async () => {
		const formContent = [
			'0 0 300 200 re W n',
			'40 120 200 2 re f',
			'40 100 200 2 re f',
			'40 80 200 2 re f',
			'40 80 2 42 re f',
			'140 80 2 42 re f',
			'240 80 2 42 re f',
			'BT /F1 10 Tf 1 0 0 1 50 106 Tm (Col A) Tj 1 0 0 1 150 106 Tm (Col B) Tj ET',
			'BT /F1 10 Tf 1 0 0 1 50 86 Tm (Alpha) Tj 1 0 0 1 150 86 Tm (10) Tj ET',
		].join('\n')
		const pageStream = [
			'BT /F1 10 Tf 40 200 Td (Intro | Note) Tj ET',
			'/FmT Do',
			'BT /F1 9 Tf 0 -1 1 0 18 200 Tm (Side Banner) Tj ET',
		].join('\n')
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 240] /Resources << /Font << /F1 4 0 R >> /XObject << /FmT 5 0 R >> >> /Contents 6 0 R >>',
					),
				},
				{ id: 4, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
				buildPDFStreamObject(
					5,
					'/Type /XObject /Subtype /Form /BBox [0 0 300 240] /Resources << /Font << /F1 4 0 R >> >>',
					encodeASCIIBytes(formContent),
				),
				buildPDFStreamObject(6, '', encodeASCIIBytes(pageStream)),
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const textPage = await createPDFPageAnalyzer(await doc.page(0)).text()
		expect(isPDFTextPage(structuredClone(textPage))).toBe(true)
		const tableBlock = textPage.blocks.find((block) => block.rows !== undefined)
		expect(tableBlock?.rows).toStrictEqual([
			['Col A', 'Col B'],
			['Alpha', '10'],
		])
		const rotated = textPage.blocks.filter((block) => block.rotate !== undefined)
		expect(rotated.map((block) => [block.rotate, block.lines[0]])).toStrictEqual([
			[90, 'Side Banner'],
		])
		expect(textPage.blocks.at(-1)?.rotate).toBe(90)
		const md = renderPDFMarkdown(textPage)
		expect(md).toContain('Intro \\| Note')
		expect(md).toContain('| Col A | Col B |\n| --- | --- |\n| Alpha | 10 |')
	})

	it('preserves raw vs normalized whitespace parity across NBSP, tab, CRLF, TJ kerning, and gutter cells (W-RIVAL-WS)', async () => {
		// Real PDF carrying WinAnsi NBSP (0xA0), literal tab + CRLF, negative TJ word gap vs kerning,
		// explicit multi-space, and a two-column gutter row whose left cell holds three spaces.
		const streamBytes = new Uint8Array([
			...encodeASCIIBytes('BT /F1 10 Tf 40 200 Td (Alpha'),
			0xa0,
			...encodeASCIIBytes('Beta) Tj 0 -16 Td (Tab\\tOne\\r\\nTwo) Tj '),
			...encodeASCIIBytes('0 -16 Td [(Word) -300 (Gap)] TJ 0 -16 Td [(Ke) -80 (rn)] TJ '),
			...encodeASCIIBytes('0 -16 Td (Left   Cell) Tj 1 0 0 1 200 136 Tm (Col2) Tj '),
			...encodeASCIIBytes('1 0 0 1 40 120 Tm (Row2) Tj 1 0 0 1 200 120 Tm (Val2) Tj ET'),
		])
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				{
					id: 4,
					body: encodeASCIIBytes(
						'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
					),
				},
				buildPDFStreamObject(5, '', streamBytes),
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const textPage = await createPDFPageAnalyzer(await doc.page(0)).text()
		const rawLines = textPage.blocks.flatMap((block) => block.lines)
		const renderedLines = renderPDFText(textPage)
			.split('\n')
			.filter((line) => line !== '')
		expect(renderedLines).toStrictEqual(rawLines)
		expect(renderedLines.some((line) => line === 'Alpha Beta')).toBe(true)
		expect(renderedLines.some((line) => line.includes('\u00a0'))).toBe(false)
		expect(renderedLines.some((line) => line.includes('Tab  One Two'))).toBe(true)
		expect(renderedLines.some((line) => line === 'Word Gap')).toBe(true)
		expect(renderedLines.some((line) => line === 'Kern')).toBe(true)
		expect(renderedLines).toContain('Left   Cell')
		expect(renderedLines).toContain('Row2')
		expect(renderedLines).toContain('Col2')
		expect(renderedLines).toContain('Val2')
	})
})
