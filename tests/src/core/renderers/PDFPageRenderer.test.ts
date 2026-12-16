import {
	createPDFDocument,
	createPDFPageRenderer,
	executePDFJob,
	isPDFError,
	PDF_GRAPHICS_DEPTH_LIMIT,
	PDFPageRenderer,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildMinimalCFFFont,
	buildMinimalGrayJPEG,
	buildMinimalTrueTypeSFNT,
	buildPDFStreamObject,
	buildScannedPDF,
	buildSimpleBlankPDF,
	buildSolidBaselineJPEG,
	buildSyntheticJPEGFrame,
	captureThrown,
	decodeRGB24PNGForTest,
	deflateZlibWeb,
	encodeASCIIBytes,
	joinPDFBytes,
} from '../../../setup.js'

// A PFA Type 1 program whose glyph `A` calls a subroutine; the eexec section is hex encoded.
const TYPE1_HEAD =
	'%!PS-AdobeFont-1.0: Minimal\n/FontMatrix [0.001 0 0 0.001 0 0] readonly def\ndup 65 /A put\ncurrentfile eexec\n'
const TYPE1_EEXEC =
	'd9d66f6370c127631d461395c0f5a29fb936938b631100c8c7e3d246e91fa6931d012bc2ca2115e64198b841d7824ee75dcee48408b4f9610f20a7e9d98864e232193d3e2265d2b189295afe7cf3989bedc916ad4751a403df282e780b9b0833fd671de59115ba569edaca7a58df61f676b80bae5f2f'

// One document whose pages each draw the shared 8 by 8 JPEG `/Im1` differently, for the scan cases.
const SCAN_JPEG = buildMinimalGrayJPEG()
const SCAN_PAGES = [
	{ box: '[0 0 8 8]', entries: '', content: 'q 8 0 0 8 0 0 cm /Im1 Do Q' },
	{ box: '[0 0 8 8]', entries: '', content: 'BT /F1 12 Tf 0 0 Td (Hi) Tj ET' },
	{ box: '[0 0 8 8]', entries: '', content: 'q 8 0 0 8 0 0 cm /Im1 Do Q 0 0 4 4 re f' },
	{ box: '[0 0 8 8]', entries: '', content: '' },
	{
		box: '[0 0 8 8]',
		entries: '',
		content: 'q 8 0 0 8 0 0 cm /Im1 Do Q q 8 0 0 8 0 0 cm /Im1 Do Q',
	},
	{ box: '[0 0 16 16]', entries: '', content: 'q 4 0 0 4 0 0 cm /Im1 Do Q' },
	{ box: '[0 0 8 8]', entries: '', content: 'q 8 0 0 8 0 0 cm /Gone Do Q' },
	{ box: '[0 0 8 8]', entries: '/Rotate 90', content: 'q 8 0 0 8 0 0 cm /Im1 Do Q' },
] as const
const SCAN_PDF = buildClassicPDF(
	[
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{
			id: 2,
			body: encodeASCIIBytes(
				`<< /Type /Pages /Kids [${SCAN_PAGES.map((_, index) => `${10 + index * 2} 0 R`).join(' ')}] /Count ${SCAN_PAGES.length} >>`,
			),
		},
		buildPDFStreamObject(
			4,
			'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
			SCAN_JPEG,
		),
		...SCAN_PAGES.flatMap((page, index) => [
			{
				id: 10 + index * 2,
				body: encodeASCIIBytes(
					`<< /Type /Page /Parent 2 0 R /MediaBox ${page.box} ${page.entries} /Resources << /XObject << /Im1 4 0 R >> >> /Contents ${11 + index * 2} 0 R >>`,
				),
			},
			buildPDFStreamObject(11 + index * 2, '', encodeASCIIBytes(page.content)),
		]),
	],
	1,
)

describe('PDFPageRenderer', () => {
	it('streams strips of at most rows rows bounded by the peak strip size', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 128 256] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '', encodeASCIIBytes('1 0 0 rg\n16 16 96 224 re f\n')),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const renderer = new PDFPageRenderer(page, { width: 128, height: 256, rows: 64 })
		expect([renderer.width, renderer.height, renderer.rows]).toStrictEqual([128, 256, 64])
		const strips = []
		for await (const strip of renderer.strips()) strips.push(strip)
		expect(strips.map((strip) => strip.y)).toStrictEqual([0, 64, 128, 192])
		expect(strips[0]?.peak).toBe(128 * 64 * 3)
		expect(strips[0]?.pixels[0]).toBe(255)
		expect(strips[1]?.pixels[(0 * 128 + 64) * 3]).toBe(255)
		expect(strips[1]?.pixels[(0 * 128 + 64) * 3 + 1]).toBe(0)
		const again = []
		for await (const strip of renderer.strips()) again.push(strip)
		expect(again.map((strip) => strip.pixels)).toStrictEqual(strips.map((strip) => strip.pixels))
	})

	it('refuses a non-positive or fractional size with FORMAT', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		expect(
			captureThrown(() => new PDFPageRenderer(page, { width: 0, height: 10, rows: 64 })),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => new PDFPageRenderer(page, { width: 10, height: 10, rows: 1.5 })),
		).toMatchObject({ code: 'FORMAT' })
	})

	it('renders antialiased fills, clips, strokes, and rotated crop boxes within peak RAM bounds', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /CropBox [20 20 180 180] /Rotate 90 /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'',
					encodeASCIIBytes(
						'q\n40 40 120 120 re W n\n0.1 0.2 0.8 rg\n20 20 160 160 re f\n0 0 0 RG\n4 w\n60 60 m 140 140 l S\nQ\n',
					),
				),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const raster = await createPDFPageRenderer(page, { width: 640, height: 640 }).render()
		expect([raster.width, raster.height, raster.channels]).toStrictEqual([640, 640, 3])
		expect(raster.peak).toBeLessThanOrEqual((640 * 640 * 3) / 10)
		expect(raster.pixels.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 255, 255))
		expect(raster.pixels[(320 * 640 + 320) * 3]).toBe(0)
		const decoded = decodeRGB24PNGForTest(await raster.png())
		expect(decoded.pixels.length).toBe(raster.pixels.length)
		expect(decoded.pixels.findIndex((value, index) => value !== raster.pixels[index])).toBe(-1)
	})

	it('strokes dashed lines with gaps and survives a 50 000 element dash array with a huge phase', async () => {
		const contents = [
			'0 0 0 RG\n4 w\n[10 10] 0 d\n0 10 m 100 10 l S\n',
			`0 0 0 RG\n4 w\n[${'1 '.repeat(50_000)}] 1000000000 d\n0 10 m 100 10 l S\n`,
		]
		const [dashed, huge] = await Promise.all(
			contents.map(async (content) => {
				const pdf = buildClassicPDF(
					[
						{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
						{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
						{
							id: 3,
							body: encodeASCIIBytes(
								'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 20] /Contents 4 0 R >>',
							),
						},
						buildPDFStreamObject(4, '', encodeASCIIBytes(content)),
					],
					1,
				)
				const page = await (await createPDFDocument(pdf)).page(0)
				return createPDFPageRenderer(page, { width: 100, height: 20 }).render()
			}),
		)
		if (dashed === undefined || huge === undefined) throw new Error('Expected two rendered pages.')
		expect(dashed.pixels[(10 * 100 + 5) * 3]).toBe(0)
		expect(dashed.pixels[(10 * 100 + 15) * 3]).toBe(255)
		expect(dashed.pixels[(10 * 100 + 25) * 3]).toBe(0)
		expect(huge.pixels).toHaveLength(100 * 20 * 3)
		expect(huge.pixels[(10 * 100 + 50) * 3]).toBeLessThan(255)
	})

	it('scans a JPEG passthrough page and a Flate page composited through an SMask onto white', async () => {
		const jpeg = buildMinimalGrayJPEG()
		const w2 = 16
		const h2 = 16
		const predSub = new Uint8Array(h2 * (1 + w2 * 3))
		for (let y = 0; y < h2; y += 1) {
			predSub[y * (1 + w2 * 3)] = 1
			predSub[y * (1 + w2 * 3) + 1] = 200
			predSub[y * (1 + w2 * 3) + 2] = 50
			predSub[y * (1 + w2 * 3) + 3] = 25
		}
		const smask = new Uint8Array(w2 * h2)
		for (let y = 4; y < 12; y += 1) {
			for (let x = 4; x < 12; x += 1) smask[y * w2 + x] = 255
		}
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 6 0 R 10 0 R] /Count 3 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
					jpeg,
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im1 Do Q')),
				{
					id: 6,
					body: encodeASCIIBytes(
						`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w2} ${h2}] /Resources << /XObject << /Im2 7 0 R >> >> /Contents 9 0 R >>`,
					),
				},
				buildPDFStreamObject(
					7,
					`/Type /XObject /Subtype /Image /Width ${w2} /Height ${h2} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /BitsPerComponent 8 /Columns ${w2} >> /SMask 8 0 R`,
					await deflateZlibWeb(predSub),
				),
				buildPDFStreamObject(
					8,
					`/Type /XObject /Subtype /Image /Width ${w2} /Height ${h2} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
					await deflateZlibWeb(smask),
				),
				buildPDFStreamObject(9, '', encodeASCIIBytes(`q ${w2} 0 0 ${h2} 0 0 cm /Im2 Do Q`)),
				{
					id: 10,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Contents 11 0 R >>',
					),
				},
				buildPDFStreamObject(11, '', encodeASCIIBytes('0 0 8 8 re f')),
			],
			1,
		)
		const document = await createPDFDocument(pdf)
		const scan1 = await createPDFPageRenderer(await document.page(0)).scan()
		expect(scan1?.format).toBe('jpeg')
		expect(scan1?.format === 'jpeg' ? scan1.jpeg : undefined).toStrictEqual(jpeg)
		const scan2 = await createPDFPageRenderer(await document.page(1)).scan()
		expect(scan2?.format).toBe('raw')
		expect(scan2?.pixels.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 255, 255))
		const center = (8 * w2 + 8) * 3
		expect(scan2?.pixels.slice(center, center + 3)).toStrictEqual(Uint8Array.of(200, 50, 25))
		expect(await createPDFPageRenderer(await document.page(2)).scan()).toBeUndefined()
	})

	it('renders embedded TrueType FontFile2, CFF FontFile3, and fallback Standard-14 Helvetica glyphs', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R /F2 6 0 R /F3 8 0 R >> >> /Contents 9 0 R >>',
					),
				},
				{
					id: 4,
					body: encodeASCIIBytes(
						'<< /Type /Font /Subtype /TrueType /BaseFont /CustomTT /Encoding /WinAnsiEncoding /FontDescriptor 5 0 R >>',
					),
				},
				{
					id: 5,
					body: encodeASCIIBytes(
						'<< /Type /FontDescriptor /FontName /CustomTT /FontFile2 10 0 R >>',
					),
				},
				{
					id: 6,
					body: encodeASCIIBytes(
						'<< /Type /Font /Subtype /Type1 /BaseFont /CustomCFF /Encoding /WinAnsiEncoding /FontDescriptor 7 0 R >>',
					),
				},
				{
					id: 7,
					body: encodeASCIIBytes(
						'<< /Type /FontDescriptor /FontName /CustomCFF /FontFile3 11 0 R >>',
					),
				},
				{ id: 8, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
				buildPDFStreamObject(
					9,
					'',
					encodeASCIIBytes(
						'BT\n/F1 40 Tf\n10 20 Td\n(A) Tj\n/F2 40 Tf\n50 0 Td\n(A) Tj\n/F3 30 Tf\n50 0 Td\n(HI) Tj\nET\n',
					),
				),
				buildPDFStreamObject(10, '', buildMinimalTrueTypeSFNT()),
				buildPDFStreamObject(11, '/Subtype /Type1C', buildMinimalCFFFont()),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const raster = await createPDFPageRenderer(page, { width: 200, height: 100 }).render()
		expect(raster.pixels[(65 * 200 + 24) * 3]).toBe(0)
		expect(raster.pixels[(65 * 200 + 70) * 3]).toBe(0)
		const dark = Array.from({ length: 35 }, (_, row) =>
			Array.from(
				{ length: 45 },
				(_cell, column) => raster.pixels[((50 + row) * 200 + 110 + column) * 3] ?? 255,
			),
		)
			.flat()
			.filter((value) => value < 200).length
		expect(dark).toBeGreaterThan(20)
	})

	it('refuses render, strips, and scan with ABORT after the signal aborts', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const controller = new AbortController()
		controller.abort(new Error('Stop render'))
		const renderer = createPDFPageRenderer(page)
		await expect(renderer.render(controller.signal)).rejects.toMatchObject({ code: 'ABORT' })
		await expect(renderer.strips(controller.signal).next()).rejects.toMatchObject({ code: 'ABORT' })
		await expect(renderer.scan(controller.signal)).rejects.toMatchObject({ code: 'ABORT' })
	})

	it('scans a whole-page JPEG as a jpeg passthrough that keeps the original bytes', async () => {
		const page = await (await createPDFDocument(SCAN_PDF)).page(0)
		const scanned = await createPDFPageRenderer(page).scan(new AbortController().signal)
		expect(scanned?.format).toBe('jpeg')
		expect(scanned?.width).toBe(8)
		expect(scanned?.height).toBe(8)
		expect(scanned?.pixels.length).toBe(8 * 8 * 3)
		expect(scanned?.format === 'jpeg' ? scanned.jpeg : undefined).toStrictEqual(SCAN_JPEG)
	})

	it.for([
		['text', 1],
		['a vector path', 2],
		['no content', 3],
		['two images', 4],
		['an image under half the page', 5],
		['a missing image resource', 6],
	] as const)('answers undefined for a page that draws %s', async ([, index]) => {
		const page = await (await createPDFDocument(SCAN_PDF)).page(index)
		expect(await createPDFPageRenderer(page).scan()).toBeUndefined()
	})

	it('renders a rotated page image as decoded pixels instead of passing the JPEG through', async () => {
		const page = await (await createPDFDocument(SCAN_PDF)).page(7)
		const scanned = await createPDFPageRenderer(page).scan()
		expect(scanned?.format).toBe('raw')
		expect([scanned?.width, scanned?.height]).toStrictEqual([8, 8])
		expect(scanned?.pixels.length).toBe(8 * 8 * 3)
	})

	it('rejects with ABORT when the signal aborts before the scan reads the page', async () => {
		const page = await (await createPDFDocument(SCAN_PDF)).page(0)
		const renderer = createPDFPageRenderer(page)
		await expect(renderer.scan(AbortSignal.abort())).rejects.toMatchObject({ code: 'ABORT' })
		expect((await renderer.scan())?.format).toBe('jpeg')
	})

	it('renders an embedded Type 1 FontFile glyph that calls a subroutine', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>',
					),
				},
				{
					id: 4,
					body: encodeASCIIBytes(
						'<< /Type /Font /Subtype /Type1 /BaseFont /Minimal /Encoding /WinAnsiEncoding /FontDescriptor 5 0 R >>',
					),
				},
				{
					id: 5,
					body: encodeASCIIBytes('<< /Type /FontDescriptor /FontName /Minimal /FontFile 7 0 R >>'),
				},
				buildPDFStreamObject(6, '', encodeASCIIBytes('BT\n/F1 100 Tf\n0 20 Td\n(A) Tj\nET\n')),
				buildPDFStreamObject(7, '', encodeASCIIBytes(`${TYPE1_HEAD}${TYPE1_EEXEC}`)),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const raster = await createPDFPageRenderer(page, { width: 100, height: 100 }).render()
		expect(raster.pixels[(78 * 100 + 18) * 3]).toBe(0)
		expect(raster.pixels[(71 * 100 + 11) * 3]).toBe(255)
	})

	it('refuses a page that nests q operators past the graphics depth cap with LIMIT', async () => {
		const [atCap, pastCap] = await Promise.all(
			[PDF_GRAPHICS_DEPTH_LIMIT, PDF_GRAPHICS_DEPTH_LIMIT + 1].map(async (saves) => {
				const document = await createPDFDocument(
					buildClassicPDF(
						[
							{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
							{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
							{
								id: 3,
								body: encodeASCIIBytes(
									'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Contents 4 0 R >>',
								),
							},
							buildPDFStreamObject(4, '', encodeASCIIBytes(`${'q\n'.repeat(saves)}0 0 4 4 re f\n`)),
						],
						1,
					),
				)
				return createPDFPageRenderer(await document.page(0), { width: 8, height: 8 })
			}),
		)
		expect((await atCap?.render())?.pixels.length).toBe(8 * 8 * 3)
		await expect(pastCap?.render()).rejects.toMatchObject({ code: 'LIMIT' })
	})

	it('applies a form XObject /Matrix stored as an indirect object', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 16 8] /Resources << /XObject << /Fm1 5 0 R >> >> /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '', encodeASCIIBytes('/Fm1 Do\n')),
				buildPDFStreamObject(
					5,
					'/Type /XObject /Subtype /Form /BBox [0 0 16 8] /Matrix 6 0 R',
					encodeASCIIBytes('1 0 0 rg\n0 0 4 4 re f\n'),
				),
				{ id: 6, body: encodeASCIIBytes('[1 0 0 1 8 0]') },
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const raster = await createPDFPageRenderer(page, { width: 16, height: 8 }).render()
		const sampled = [
			[1, 6],
			[9, 6],
		].map(([x = 0, y = 0]) =>
			Array.from(raster.pixels.slice((y * 16 + x) * 3, (y * 16 + x) * 3 + 3)),
		)
		expect(sampled).toStrictEqual([
			[255, 255, 255],
			[255, 0, 0],
		])
	})

	it('refuses a page without a positive extent and stops interpreting after the signal aborts', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		expect(
			captureThrown(
				() =>
					new PDFPageRenderer(
						{
							index: page.index,
							number: page.number,
							reference: page.reference,
							mediaBox: page.mediaBox,
							cropBox: page.cropBox,
							width: page.width,
							height: 0,
							rotate: page.rotate,
							dictionary: page.dictionary,
							document: page.document,
							resources: (signal) => page.resources(signal),
							contents: (signal) => page.contents(signal),
						},
						{ width: 8, height: 8, rows: 8 },
					),
			),
		).toMatchObject({ code: 'FORMAT' })
		const controller = new AbortController()
		const renderer = new PDFPageRenderer(
			{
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
				contents: async (signal) => {
					const bytes = await page.contents(signal)
					controller.abort()
					return bytes
				},
			},
			{ width: 8, height: 8, rows: 8 },
		)
		await expect(renderer.render(controller.signal)).rejects.toMatchObject({ code: 'ABORT' })
	})

	it('paints a form XObject drawn twice from the same resources', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 16 8] /Resources << /XObject << /Fm1 5 0 R >> >> /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '', encodeASCIIBytes('/Fm1 Do\nq 1 0 0 1 8 0 cm /Fm1 Do Q\n')),
				buildPDFStreamObject(
					5,
					'/Type /XObject /Subtype /Form /BBox [0 0 16 8]',
					encodeASCIIBytes('1 0 0 rg\n0 0 4 4 re f\n'),
				),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const raster = await createPDFPageRenderer(page, { width: 16, height: 8 }).render()
		const sampled = [
			[1, 6],
			[9, 6],
			[6, 6],
		].map(([x = 0, y = 0]) =>
			Array.from(raster.pixels.slice((y * 16 + x) * 3, (y * 16 + x) * 3 + 3)),
		)
		expect(sampled).toStrictEqual([
			[255, 0, 0],
			[255, 0, 0],
			[255, 255, 255],
		])
	})

	it('decodes 3-component YCbCr, 4-component CMYK, progressive, and DRI restart JPEGs through DCTDecode', async () => {
		const progressive = Uint8Array.of(
			0xff,
			0xd8,
			0xff,
			0xdb,
			0x00,
			0x43,
			0x00,
			...Array.from({ length: 64 }, () => 1),
			0xff,
			0xc2,
			0x00,
			0x0b,
			0x08,
			0x00,
			0x08,
			0x00,
			0x08,
			0x01,
			0x01,
			0x11,
			0x00,
			0xff,
			0xc4,
			0x00,
			0x14,
			0x00,
			0x01,
			...Array.from({ length: 16 }, () => 0),
			0xff,
			0xc4,
			0x00,
			0x14,
			0x10,
			0x01,
			...Array.from({ length: 16 }, () => 0),
			0xff,
			0xda,
			0x00,
			0x08,
			0x01,
			0x01,
			0x00,
			0x00,
			0x00,
			0x00,
			0x00,
			0xff,
			0xda,
			0x00,
			0x08,
			0x01,
			0x01,
			0x00,
			0x01,
			0x3f,
			0x00,
			0x00,
			0xff,
			0xd9,
		)
		const restarted = Uint8Array.of(
			0xff,
			0xd8,
			0xff,
			0xdb,
			0x00,
			0x43,
			0x00,
			...Array.from({ length: 64 }, () => 1),
			0xff,
			0xc0,
			0x00,
			0x0b,
			0x08,
			0x00,
			0x08,
			0x00,
			0x10,
			0x01,
			0x01,
			0x11,
			0x00,
			0xff,
			0xdd,
			0x00,
			0x04,
			0x00,
			0x01,
			0xff,
			0xc4,
			0x00,
			0x14,
			0x00,
			0x01,
			...Array.from({ length: 16 }, () => 0),
			0xff,
			0xc4,
			0x00,
			0x14,
			0x10,
			0x01,
			...Array.from({ length: 16 }, () => 0),
			0xff,
			0xda,
			0x00,
			0x08,
			0x01,
			0x01,
			0x00,
			0x00,
			0x3f,
			0x00,
			0x00,
			0xff,
			0xd0,
			0x00,
			0xff,
			0xd9,
		)
		const cases = [
			{ bytes: buildSyntheticJPEGFrame(8, 8, 3), width: 8, rgb: [128, 128, 128] },
			{ bytes: buildSyntheticJPEGFrame(8, 8, 4), width: 8, rgb: [64, 64, 64] },
			{ bytes: progressive, width: 8, rgb: [128, 128, 128] },
			{ bytes: restarted, width: 16, rgb: [128, 128, 128] },
		] as const
		for (const item of cases) {
			const pdf = buildClassicPDF(
				[
					{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
					{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
					{
						id: 3,
						body: encodeASCIIBytes(
							`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${item.width} 8] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>`,
						),
					},
					buildPDFStreamObject(
						4,
						`/Type /XObject /Subtype /Image /Width ${item.width} /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
						item.bytes,
					),
					buildPDFStreamObject(5, '', encodeASCIIBytes(`q ${item.width} 0 0 8 0 0 cm /Im1 Do Q`)),
				],
				1,
			)
			const page = await (await createPDFDocument(pdf)).page(0)
			const scanned = await createPDFPageRenderer(page).scan()
			expect(scanned?.format).toBe('jpeg')
			expect([scanned?.width, scanned?.height]).toStrictEqual([item.width, 8])
			expect(Array.from(scanned?.pixels.subarray(0, 3) ?? [])).toStrictEqual(item.rgb)
			const raster = await createPDFPageRenderer(page, { width: item.width, height: 8 }).render()
			expect(Array.from(raster.pixels.subarray(0, 3))).toStrictEqual(item.rgb)
		}
	})

	it('refuses malformed, unsupported, and oversized DCTDecode JPEGs with FORMAT, UNSUPPORTED, and LIMIT', async () => {
		const malformed: readonly Uint8Array[] = [
			Uint8Array.of(0, 1, 2, 3),
			Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
			buildSyntheticJPEGFrame(8, 8, 1, 0x11, true),
			buildSyntheticJPEGFrame(0, 8, 1),
			buildSyntheticJPEGFrame(8, 0, 1),
			buildSyntheticJPEGFrame(8, 8, 0),
			buildSyntheticJPEGFrame(8, 8, 5),
		]
		for (const payload of malformed) {
			const page = await (await createPDFDocument(buildScannedPDF('DCTDecode', payload))).page(0)
			const err = await createPDFPageRenderer(page, { width: 8, height: 8 })
				.render()
				.catch((reason: unknown) => reason)
			expect(isPDFError(err)).toBe(true)
			expect(err).toMatchObject({ code: 'FORMAT' })
		}

		const unsupported: readonly Uint8Array[] = [
			Uint8Array.of(
				0xff,
				0xd8,
				0xff,
				0xc0,
				0x00,
				0x0b,
				0x0c,
				0x00,
				0x08,
				0x00,
				0x08,
				0x01,
				0x01,
				0x11,
				0x00,
				0xff,
				0xd9,
			),
			Uint8Array.of(
				0xff,
				0xd8,
				0xff,
				0xc3,
				0x00,
				0x0b,
				0x08,
				0x00,
				0x08,
				0x00,
				0x08,
				0x01,
				0x01,
				0x11,
				0x00,
				0xff,
				0xd9,
			),
			Uint8Array.of(
				0xff,
				0xd8,
				0xff,
				0xc9,
				0x00,
				0x0b,
				0x08,
				0x00,
				0x08,
				0x00,
				0x08,
				0x01,
				0x01,
				0x11,
				0x00,
				0xff,
				0xd9,
			),
		]
		for (const payload of unsupported) {
			const page = await (await createPDFDocument(buildScannedPDF('DCTDecode', payload))).page(0)
			const err = await createPDFPageRenderer(page, { width: 8, height: 8 })
				.render()
				.catch((reason: unknown) => reason)
			expect(isPDFError(err)).toBe(true)
			expect(err).toMatchObject({ code: 'UNSUPPORTED' })
		}

		const oversized: readonly Uint8Array[] = [
			buildSyntheticJPEGFrame(65_535, 65_535, 4),
			buildSyntheticJPEGFrame(20_001, 1, 1),
			buildSyntheticJPEGFrame(1, 20_001, 1),
			buildSyntheticJPEGFrame(5000, 5000, 1),
			buildSyntheticJPEGFrame(4700, 4700, 4, 0x44),
		]
		for (const payload of oversized) {
			const page = await (await createPDFDocument(buildScannedPDF('DCTDecode', payload))).page(0)
			const err = await createPDFPageRenderer(page, { width: 8, height: 8 })
				.render()
				.catch((reason: unknown) => reason)
			expect(isPDFError(err)).toBe(true)
			expect(err).toMatchObject({ code: 'LIMIT' })
		}
	})

	it('refuses raster.png with ABORT when the signal aborts after rendering', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const controller = new AbortController()
		const raster = await createPDFPageRenderer(page, { width: 8, height: 8 }).render(
			controller.signal,
		)
		controller.abort(new Error('Stop PNG'))
		const err = await raster.png().catch((reason: unknown) => reason)
		expect(isPDFError(err)).toBe(true)
		expect(err).toMatchObject({ code: 'ABORT' })
	})

	it('enforces document limits on oversized XObjects, truncated XObjects, render(), and #decodeJPEG', async () => {
		// Oversized 65536x65536 0-byte XObject throws PDFError('LIMIT'), never V8 RangeError.
		const hugeXObjPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 16 16] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 65536 /Height 65536 /ColorSpace /DeviceRGB /BitsPerComponent 8',
					new Uint8Array(0),
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 16 0 0 16 0 0 cm /Im1 Do Q')),
			],
			1,
		)
		const hugePage = await (await createPDFDocument(hugeXObjPdf)).page(0)
		await expect(
			createPDFPageRenderer(hugePage, { width: 16, height: 16 }).render(),
		).rejects.toMatchObject({ code: 'LIMIT' })
		const jobOutcome = await executePDFJob(
			{ operation: 'render', source: { via: 'bytes', bytes: hugeXObjPdf }, index: 0 },
			hugeXObjPdf,
		)
		expect(jobOutcome).toMatchObject({ operation: 'render', code: 'LIMIT' })

		// Truncated non-DCT XObject throws PDFError('FORMAT').
		const truncPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 16 16] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 40 /Height 40 /ColorSpace /DeviceRGB /BitsPerComponent 8',
					new Uint8Array(10),
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 16 0 0 16 0 0 cm /Im1 Do Q')),
			],
			1,
		)
		const truncPage = await (await createPDFDocument(truncPdf)).page(0)
		await expect(
			createPDFPageRenderer(truncPage, { width: 16, height: 16 }).render(),
		).rejects.toMatchObject({ code: 'FORMAT' })

		// Oversized render() throws PDFError('LIMIT'), never RangeError.
		const blankPage = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		await expect(
			new PDFPageRenderer(blankPage, { width: 30_000, height: 30_000, rows: 64 }).render(),
		).rejects.toMatchObject({ code: 'LIMIT' })

		// Document limits are forwarded into #decodeJPEG (8x8 JPEG needs 192 RGB bytes > limit 64).
		const dctPdf = buildScannedPDF('DCTDecode', buildMinimalGrayJPEG())
		const tightDoc = await createPDFDocument(dctPdf, {
			limits: { extent: 100, stream: { bytes: 64 } },
		})
		const tightPage = await tightDoc.page(0)
		await expect(
			createPDFPageRenderer(tightPage, { width: 8, height: 8 }).render(),
		).rejects.toMatchObject({ code: 'LIMIT' })
	})

	it('applies explicit /Mask polarity and /Decode, /SMask bpc/DCT/Decode/Matte, chained /DCTDecode, and non-APP14 CMYK /Decode', async () => {
		// 1) Explicit 1-bit /Mask: 0 = opaque, 1 = masked; /Decode [1 0] flips it.
		const maskPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2 1] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 6 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 5 0 R',
					Uint8Array.of(255, 0, 0, 255, 0, 0),
				),
				buildPDFStreamObject(
					5,
					'/Type /XObject /Subtype /Image /ImageMask true /Width 2 /Height 1 /BitsPerComponent 1',
					Uint8Array.of(0x40), // bits 0, 1
				),
				buildPDFStreamObject(6, '', encodeASCIIBytes('q 2 0 0 1 0 0 cm /Im1 Do Q')),
				buildPDFStreamObject(
					7,
					'/Type /XObject /Subtype /Image /ImageMask true /Width 2 /Height 1 /BitsPerComponent 1 /Decode [1 0]',
					Uint8Array.of(0x40),
				),
				{
					id: 8,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2 1] /Resources << /XObject << /Im2 9 0 R >> >> /Contents 10 0 R >>',
					),
				},
				buildPDFStreamObject(
					9,
					'/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 7 0 R',
					Uint8Array.of(255, 0, 0, 255, 0, 0),
				),
				buildPDFStreamObject(10, '', encodeASCIIBytes('q 2 0 0 1 0 0 cm /Im2 Do Q')),
			],
			1,
		)
		const maskDoc = await createPDFDocument(maskPdf)
		const rMask = await createPDFPageRenderer(await maskDoc.page(0), {
			width: 2,
			height: 1,
		}).render()
		expect(Array.from(rMask.pixels)).toStrictEqual([255, 0, 0, 255, 255, 255])
		const rInvMask = await createPDFPageRenderer(await maskDoc.page(1), {
			width: 2,
			height: 1,
		}).render()
		expect(Array.from(rInvMask.pixels)).toStrictEqual([255, 255, 255, 255, 0, 0])

		// 2) /SMask with /Matte [0 0 0] un-premultiplies halo-free over white, plus 4-bit SMask and DCT SMask.
		const smaskDct = buildSolidBaselineJPEG([128])
		const mattePdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 2 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2 1] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 6 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R',
					Uint8Array.of(128, 0, 0, 128, 0, 0),
				),
				buildPDFStreamObject(
					5,
					'/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 4 /Matte [0 0 0]',
					Uint8Array.of(0x88), // 4-bit 8/15 ~= 0.533 alpha
				),
				buildPDFStreamObject(6, '', encodeASCIIBytes('q 2 0 0 1 0 0 cm /Im1 Do Q')),
				{
					id: 7,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im2 8 0 R >> >> /Contents 10 0 R >>',
					),
				},
				buildPDFStreamObject(
					8,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 9 0 R',
					new Uint8Array(8 * 8 * 3).fill(0),
				),
				buildPDFStreamObject(
					9,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
					smaskDct,
				),
				buildPDFStreamObject(10, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im2 Do Q')),
			],
			1,
		)
		const matteDoc = await createPDFDocument(mattePdf)
		const rMatte = await createPDFPageRenderer(await matteDoc.page(0), {
			width: 2,
			height: 1,
		}).render()
		// Un-premultiplied red (240..255, 0, 0) at ~0.533 alpha over white -> R ~= 255 (halo would be ~191).
		expect(rMatte.pixels[0]).toBeGreaterThanOrEqual(245)
		expect(rMatte.pixels[1]).toBeGreaterThanOrEqual(110)
		expect(rMatte.pixels[1]).toBeLessThanOrEqual(135)
		const rDctSmask = await createPDFPageRenderer(await matteDoc.page(1), {
			width: 8,
			height: 8,
		}).render()
		expect(rDctSmask.pixels[0]).toBeGreaterThanOrEqual(125)
		expect(rDctSmask.pixels[0]).toBeLessThanOrEqual(130)

		// 3) Chained [/FlateDecode /DCTDecode], Grayscale /Decode [1 0], non-APP14 CMYK /Decode, & Gray/CMYK color-key /Mask.
		const blackGrayJpeg = buildSolidBaselineJPEG([0])
		const flatedBlackJpeg = await deflateZlibWeb(blackGrayJpeg)
		const whiteCmykJpeg = buildSolidBaselineJPEG([0, 0, 0, 0]) // non-APP14 0% ink = WHITE
		const dctChainPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{
					id: 2,
					body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 6 0 R 9 0 R 12 0 R] /Count 4 >>'),
				},
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter [/FlateDecode /DCTDecode] /Decode [1 0]',
					flatedBlackJpeg,
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im1 Do Q')),
				{
					id: 6,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im2 7 0 R >> >> /Contents 8 0 R >>',
					),
				},
				buildPDFStreamObject(
					7,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					whiteCmykJpeg,
				),
				buildPDFStreamObject(8, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im2 Do Q')),
				{
					id: 9,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im3 10 0 R >> >> /Contents 11 0 R >>',
					),
				},
				buildPDFStreamObject(
					10,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode /Mask [0 10]',
					blackGrayJpeg,
				),
				buildPDFStreamObject(11, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im3 Do Q')),
				{
					id: 12,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im4 13 0 R >> >> /Contents 14 0 R >>',
					),
				},
				buildPDFStreamObject(
					13,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0] /Mask [0 10 0 10 0 10 0 10]',
					whiteCmykJpeg,
				),
				buildPDFStreamObject(14, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im4 Do Q')),
			],
			1,
		)
		const dctChainDoc = await createPDFDocument(dctChainPdf)
		// Page 0: Flate+DCT black gray inverted by /Decode [1 0] -> white (255, 255, 255).
		const p0 = await createPDFPageRenderer(await dctChainDoc.page(0), {
			width: 8,
			height: 8,
		}).render()
		expect(Array.from(p0.pixels.subarray(0, 3))).toStrictEqual([255, 255, 255])
		// Page 1: non-APP14 CMYK (0,0,0,0) default /Decode -> white (255, 255, 255), NOT black (0,0,0).
		const p1 = await createPDFPageRenderer(await dctChainDoc.page(1), {
			width: 8,
			height: 8,
		}).render()
		expect(Array.from(p1.pixels.subarray(0, 3))).toStrictEqual([255, 255, 255])
		// Page 2: gray DCT with color-key /Mask [0 10] masks black -> background white (255, 255, 255).
		const p2 = await createPDFPageRenderer(await dctChainDoc.page(2), {
			width: 8,
			height: 8,
		}).render()
		expect(Array.from(p2.pixels.subarray(0, 3))).toStrictEqual([255, 255, 255])
		// Page 3: CMYK DCT inverted to black by /Decode [1 0 ...], but masked by 4-comp color-key -> white.
		const p3 = await createPDFPageRenderer(await dctChainDoc.page(3), {
			width: 8,
			height: 8,
		}).render()
		expect(Array.from(p3.pixels.subarray(0, 3))).toStrictEqual([255, 255, 255])
	})

	it('isolates Form XObject /F1 glyph outlines from page /F1 and closes per-subpath compound strokes independently', async () => {
		// Build a second CFF font whose glyph 'A' occupies the RIGHT half (x: 500..900) instead of left (x: 0..500).
		const nameIndex = Uint8Array.of(0, 1, 1, 1, 2, 66)
		const cs0 = Uint8Array.of(14)
		// 500 0 rmoveto 400 hlineto 700 vlineto -400 hlineto endchar
		const cs1 = Uint8Array.of(248, 136, 139, 21, 248, 36, 6, 249, 80, 7, 252, 36, 6, 14)
		const csIndex = Uint8Array.of(
			0,
			2,
			1,
			1,
			1 + cs0.length,
			1 + cs0.length + cs1.length,
			...cs0,
			...cs1,
		)
		const charset = Uint8Array.of(0, 0, 34)
		const strIndex = Uint8Array.of(0, 0)
		const gsubrIndex = Uint8Array.of(0, 0)
		const topDict = Uint8Array.of(162, 15, 165, 17)
		const topIndex = Uint8Array.of(0, 1, 1, 1, 1 + topDict.length, ...topDict)
		const rightCff = joinPDFBytes([
			Uint8Array.of(1, 0, 4, 1),
			nameIndex,
			topIndex,
			strIndex,
			gsubrIndex,
			charset,
			csIndex,
		])
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 12 0 R] /Count 2 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 60] /Resources << /Font << /F1 4 0 R >> /XObject << /Fm1 7 0 R >> >> /Contents 11 0 R >>',
					),
				},
				{
					id: 4,
					body: encodeASCIIBytes(
						'<< /Type /Font /Subtype /Type1 /BaseFont /LeftCFF /Encoding /WinAnsiEncoding /FontDescriptor 5 0 R >>',
					),
				},
				{
					id: 5,
					body: encodeASCIIBytes('<< /Type /FontDescriptor /FontName /LeftCFF /FontFile3 6 0 R >>'),
				},
				buildPDFStreamObject(6, '/Subtype /Type1C', buildMinimalCFFFont()),
				buildPDFStreamObject(
					7,
					'/Type /XObject /Subtype /Form /BBox [0 0 120 60] /Resources << /Font << /F1 8 0 R >> >>',
					encodeASCIIBytes('BT /F1 40 Tf 60 10 Td (A) Tj ET'),
				),
				{
					id: 8,
					body: encodeASCIIBytes(
						'<< /Type /Font /Subtype /Type1 /BaseFont /RightCFF /Encoding /WinAnsiEncoding /FontDescriptor 9 0 R >>',
					),
				},
				{
					id: 9,
					body: encodeASCIIBytes(
						'<< /Type /FontDescriptor /FontName /RightCFF /FontFile3 10 0 R >>',
					),
				},
				buildPDFStreamObject(10, '/Subtype /Type1C', rightCff),
				buildPDFStreamObject(11, '', encodeASCIIBytes('BT /F1 40 Tf 0 10 Td (A) Tj ET /Fm1 Do')),
				// Page 1: compound path `re` (closed) followed by open `m l S` -> 4th side of rect stays closed!
				{
					id: 12,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 30] /Contents 13 0 R >>',
					),
				},
				buildPDFStreamObject(
					13,
					'',
					encodeASCIIBytes('0 0 0 RG 2 w 5 5 20 20 re 35 15 m 55 15 l S'),
				),
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const glyphRaster = await createPDFPageRenderer(await doc.page(0), {
			width: 120,
			height: 60,
		}).render()
		// Page /F1 draws left half at x=10 (dark); Form /F1 draws right half at x=60+28=88 (dark) and x=65 (white!).
		expect(glyphRaster.pixels[(35 * 120 + 10) * 3]).toBe(0)
		expect(glyphRaster.pixels[(35 * 120 + 65) * 3]).toBe(255)
		expect(glyphRaster.pixels[(35 * 120 + 88) * 3]).toBe(0)

		const strokeRaster = await createPDFPageRenderer(await doc.page(1), {
			width: 60,
			height: 30,
		}).render()
		// Left vertical edge of `5 5 20 20 re` (x=5, y=15) MUST be stroked dark even though `m l` followed!
		expect(strokeRaster.pixels[(15 * 60 + 5) * 3]).toBe(0)
	})

	it('scans 300-DPI Letter pages by CropBox points with Tr 3 OCR, [/DCTDecode] array filter, and Form XObject unwrap', async () => {
		const jpeg300 = buildSyntheticJPEGFrame(64, 80, 1)
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 6 0 R 9 0 R] /Count 3 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> /Font << /F1 12 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 64 /Height 80 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter [/DCTDecode]',
					jpeg300,
				),
				buildPDFStreamObject(
					5,
					'',
					encodeASCIIBytes(
						'q 612 0 0 792 0 0 cm /Im0 Do Q BT 3 Tr /F1 12 Tf 10 100 Td (OCR) Tj ET',
					),
				),
				// Page 1: wrapped inside a single Form XObject.
				{
					id: 6,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Fm0 7 0 R >> >> /Contents 8 0 R >>',
					),
				},
				buildPDFStreamObject(
					7,
					'/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >>',
					encodeASCIIBytes('q 612 0 0 792 0 0 cm /Im0 Do Q'),
				),
				buildPDFStreamObject(8, '', encodeASCIIBytes('/Fm0 Do')),
				// Page 2: transparent gs ca=0.5 rejects direct jpeg passthrough and falls back to raw.
				{
					id: 9,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> /ExtGState << /GS1 10 0 R >> >> /Contents 11 0 R >>',
					),
				},
				{ id: 10, body: encodeASCIIBytes('<< /Type /ExtGState /ca 0.5 >>') },
				buildPDFStreamObject(11, '', encodeASCIIBytes('q /GS1 gs 612 0 0 792 0 0 cm /Im0 Do Q')),
				{
					id: 12,
					body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
				},
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const scan0 = await createPDFPageRenderer(await doc.page(0)).scan()
		expect(scan0?.format).toBe('jpeg')
		expect([scan0?.width, scan0?.height]).toStrictEqual([64, 80])
		const scan1 = await createPDFPageRenderer(await doc.page(1)).scan()
		expect(scan1?.format).toBe('jpeg')
		expect([scan1?.width, scan1?.height]).toStrictEqual([64, 80])
		const scan2 = await createPDFPageRenderer(await doc.page(2)).scan()
		expect(scan2?.format).toBe('raw')
	})

	it('produces identical pixels from render() and strips() across partial trailing strips', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'',
					encodeASCIIBytes(
						'0.2 0.6 0.9 rg\n10 10 80 80 re f\n0.9 0.1 0.2 RG\n4 w\n5 5 m 95 95 l S\n',
					),
				),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const renderer = new PDFPageRenderer(page, { width: 50, height: 55, rows: 16 })
		const rendered = await renderer.render()
		const assembled = new Uint8Array(50 * 55 * 3)
		for await (const strip of renderer.strips()) {
			assembled.set(strip.pixels, strip.y * 50 * 3)
		}
		expect(rendered.pixels).toStrictEqual(assembled)
	})

	it('decodes 4-component YCCK (APP14 transform=2) baseline JPEG with exact ink inversion', async () => {
		const baseCmyk = buildSolidBaselineJPEG([0, 128, 128, 0])
		const ycck = new Uint8Array(baseCmyk.length + 16)
		ycck.set(baseCmyk.subarray(0, 2), 0)
		ycck.set(Uint8Array.of(0xff, 0xee, 0x00, 0x0e, 65, 100, 111, 98, 101, 0, 0, 100, 0, 0, 0, 2), 2)
		ycck.set(baseCmyk.subarray(2), 18)
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					ycck,
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im1 Do Q')),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const raster = await createPDFPageRenderer(page, { width: 8, height: 8 }).render()
		expect(Array.from(raster.pixels.subarray(0, 3))).toStrictEqual([0, 0, 0])
	})

	it('skips JPEG decoding on scan({ decoded: false }) for eligible JPEGs and preserves raw fallback', async () => {
		const page0 = await (await createPDFDocument(SCAN_PDF)).page(0)
		const skipped = await createPDFPageRenderer(page0).scan({ decoded: false })
		expect(skipped?.format).toBe('jpeg')
		expect(skipped !== undefined && 'pixels' in skipped).toBe(false)
		expect(skipped?.width).toBe(8)
		expect(skipped?.height).toBe(8)
		expect(skipped?.format === 'jpeg' ? skipped.jpeg : undefined).toStrictEqual(SCAN_JPEG)

		// A header-only 8x8 SOF0 JPEG without scan data passes scan({ decoded: false }) while decoded: true fails.
		const headerOnlyJpeg = Uint8Array.of(
			0xff,
			0xd8,
			0xff,
			0xc0,
			0x00,
			0x0b,
			0x08,
			0x00,
			0x08,
			0x00,
			0x08,
			0x01,
			0x01,
			0x11,
			0x00,
			0xff,
			0xd9,
		)
		const headerOnlyPdf = buildScannedPDF('DCTDecode', headerOnlyJpeg)
		const headerOnlyPage = await (await createPDFDocument(headerOnlyPdf)).page(0)
		const headerOnlySkipped = await createPDFPageRenderer(headerOnlyPage).scan({ decoded: false })
		expect(headerOnlySkipped).toEqual({
			format: 'jpeg',
			width: 8,
			height: 8,
			jpeg: headerOnlyJpeg,
		})
		await expect(
			createPDFPageRenderer(headerOnlyPage).scan({ decoded: true }),
		).rejects.toMatchObject({
			code: 'FORMAT',
		})

		// A JPEG missing its SOF frame header is rejected with FORMAT even when decoded is false.
		const truncatedJpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
		const truncatedPage = await (
			await createPDFDocument(buildScannedPDF('DCTDecode', truncatedJpeg))
		).page(0)
		await expect(
			createPDFPageRenderer(truncatedPage).scan({ decoded: false }),
		).rejects.toMatchObject({
			code: 'FORMAT',
		})

		// Non-direct images (rotated page) still render as raw pixels even when decoded is false.
		const rotatedPage = await (await createPDFDocument(SCAN_PDF)).page(7)
		const rotatedScan = await createPDFPageRenderer(rotatedPage).scan({ decoded: false })
		expect(rotatedScan?.format).toBe('raw')
		expect(rotatedScan !== undefined && 'pixels' in rotatedScan).toBe(true)

		// Invalid scan options and aborted signals are refused with FORMAT and ABORT.
		await expect(
			createPDFPageRenderer(page0).scan(JSON.parse('{"decoded":"nope"}')),
		).rejects.toMatchObject({ code: 'FORMAT' })
		await expect(
			createPDFPageRenderer(page0).scan({ decoded: false }, AbortSignal.abort()),
		).rejects.toMatchObject({ code: 'ABORT' })
	})

	it('decodes multi-MCU CMYK JPEG with 10-bit Huffman codes, FF00 stuffing, DRI/RST, and rejects corrupt DHT/DQT', async () => {
		const qTable = new Uint8Array(64).fill(8)
		// DC table: 1-bit code 0 -> cat 0; 10-bit code 0b1000000000 -> cat 8. AC table: 1-bit code 0 -> EOB.
		const dhtDC: readonly number[] = [
			0xff, 0xc4, 0x00, 0x15, 0x00, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 8,
		]
		const dhtAC: readonly number[] = [
			0xff, 0xc4, 0x00, 0x14, 0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
		]
		const jpeg = Uint8Array.of(
			0xff,
			0xd8,
			0xff,
			0xdb,
			0x00,
			0x43,
			0x00,
			...qTable,
			// SOF0 16x8 CMYK (4 components, 1x1 sampling -> 2 MCUs across).
			0xff,
			0xc0,
			0x00,
			0x14,
			0x08,
			0x00,
			0x08,
			0x00,
			0x10,
			0x04,
			1,
			0x11,
			0,
			2,
			0x11,
			0,
			3,
			0x11,
			0,
			4,
			0x11,
			0,
			0xff,
			0xdd,
			0x00,
			0x04,
			0x00,
			0x01,
			...dhtDC,
			...dhtAC,
			0xff,
			0xda,
			0x00,
			0x0e,
			0x04,
			1,
			0x00,
			2,
			0x00,
			3,
			0x00,
			4,
			0x00,
			0x00,
			0x3f,
			0x00,
			// MCU 0: C=128, M=128, Y=128, K=+255 (clamps to 255) -> 0x02, 0x00, 0xFF, 0x00 (stuffed), 0x7F.
			0x02,
			0x00,
			0xff,
			0x00,
			0x7f,
			0xff,
			0xd0, // RST0
			// MCU 1: C=128, M=128, Y=128, K=0 (diff=-128 -> mag 0x7F) -> 0x02, 0x00, 0x7F, 0x7F.
			0x02,
			0x00,
			0x7f,
			0x7f,
			0xff,
			0xd9,
		)
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 16 8] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 16 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					jpeg,
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 16 0 0 8 0 0 cm /Im1 Do Q')),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const raster = await createPDFPageRenderer(page, { width: 16, height: 8 }).render()
		// Left MCU has K=255 -> black [0, 0, 0]; right MCU has C=M=Y=128, K=0 -> grey ~[127, 127, 127].
		expect(Array.from(raster.pixels.subarray(0, 3))).toStrictEqual([0, 0, 0])
		expect(raster.pixels[8 * 3]).toBeGreaterThan(100)

		const badDHT = new Uint8Array(jpeg)
		const dhtIndex = badDHT.indexOf(0xc4)
		badDHT[dhtIndex + 2] = 0x00
		badDHT[dhtIndex + 3] = 0x04 // Truncated DHT segment length.
		const badDhtPage = await (await createPDFDocument(buildScannedPDF('DCTDecode', badDHT))).page(0)
		await expect(
			createPDFPageRenderer(badDhtPage, { width: 8, height: 8 }).render(),
		).rejects.toMatchObject({
			code: 'FORMAT',
		})

		const badDQT = new Uint8Array(jpeg)
		const dqtIndex = badDQT.indexOf(0xdb)
		badDQT[dqtIndex + 2] = 0x00
		badDQT[dqtIndex + 3] = 0x05 // Short DQT segment length.
		const badDqtPage = await (await createPDFDocument(buildScannedPDF('DCTDecode', badDQT))).page(0)
		await expect(
			createPDFPageRenderer(badDqtPage, { width: 8, height: 8 }).render(),
		).rejects.toMatchObject({
			code: 'FORMAT',
		})
	})

	it('maintains render/strips parity with SMask image compositing and aborts mid-render', async () => {
		// 2x2 red RGB pixels with diagonal 0 / 255 /SMask.
		const rgb = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0)
		const mask = Uint8Array.of(255, 0, 0, 255)
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 6 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R',
					rgb,
				),
				buildPDFStreamObject(
					5,
					'/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8',
					mask,
				),
				buildPDFStreamObject(6, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im1 Do Q')),
			],
			1,
		)
		const page = await (await createPDFDocument(pdf)).page(0)
		const renderer = new PDFPageRenderer(page, { width: 8, height: 8, rows: 2 })
		const rendered = await renderer.render()
		const assembled = new Uint8Array(8 * 8 * 3)
		for await (const strip of renderer.strips()) {
			assembled.set(strip.pixels, strip.y * 8 * 3)
		}
		expect(rendered.pixels).toStrictEqual(assembled)
		expect(Array.from(rendered.pixels.subarray(0, 3))).toStrictEqual([255, 0, 0])
		expect(Array.from(rendered.pixels.subarray(4 * 3, 4 * 3 + 3))).toStrictEqual([255, 255, 255])

		const controller = new AbortController()
		const seenStrips: number[] = []
		await expect(async () => {
			for await (const strip of renderer.strips(controller.signal)) {
				seenStrips.push(strip.y)
				controller.abort()
			}
		}).rejects.toMatchObject({ code: 'ABORT' })
		expect(seenStrips).toEqual([0])
	})

	it('reads JPEG frame dimensions directly on scan({ decoded: false }) when XObject dimensions disagree', async () => {
		const frameJpeg = buildSyntheticJPEGFrame(6, 4, 1)
		const mismatchPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 6 4] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 99 /Height 77 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
					frameJpeg,
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 6 0 0 4 0 0 cm /Im1 Do Q')),
			],
			1,
		)
		const page = await (await createPDFDocument(mismatchPdf)).page(0)
		const skipped = await createPDFPageRenderer(page).scan({ decoded: false })
		const decoded = await createPDFPageRenderer(page).scan({ decoded: true })
		expect(skipped?.width).toBe(6)
		expect(skipped?.height).toBe(4)
		expect(decoded?.width).toBe(6)
		expect(decoded?.height).toBe(4)
	})

	it('renders Separation spot colors and Separation image XObjects using their tint function instead of cyan fallback', async () => {
		const spotPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 4 4] /Resources << /ColorSpace << /CS1 [/Separation /SpotRed 4 0 R 5 0 R] >> /XObject << /Im1 6 0 R >> >> /Contents 7 0 R >>',
					),
				},
				{ id: 4, body: encodeASCIIBytes('/DeviceCMYK') },
				{
					id: 5,
					body: encodeASCIIBytes(
						'<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 0.9 0.8 0] /N 1 >>',
					),
				},
				buildPDFStreamObject(
					6,
					'/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /CS1 /BitsPerComponent 8',
					Uint8Array.of(255),
				),
				buildPDFStreamObject(
					7,
					'',
					encodeASCIIBytes('/CS1 cs 1 scn 0 0 2 4 re f q 2 0 0 4 2 0 cm /Im1 Do Q'),
				),
			],
			1,
		)
		const page = await (await createPDFDocument(spotPdf)).page(0)
		const rendered = await createPDFPageRenderer(page, { width: 4, height: 4, rows: 4 }).render()
		// Left half (fill rectangle) and right half (image) must both render spot red [255, 25, 51], not pure cyan [0, 255, 255].
		expect(Array.from(rendered.pixels.subarray(0, 3))).toStrictEqual([255, 25, 51])
		expect(Array.from(rendered.pixels.subarray(3 * 3, 4 * 3))).toStrictEqual([255, 25, 51])
	})

	it('decodes progressive 4-channel CMYK and YCCK JPEGs and honors APP14 polarity, /Decode, /Mask, /Matte, and LIMIT mapping', async () => {
		const qTable = new Uint8Array(64).fill(8)
		const dhtDC = Uint8Array.of(
			0xff,
			0xc4,
			0x00,
			0x15,
			0x00,
			2,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			8,
		)
		const dhtAC = Uint8Array.of(
			0xff,
			0xc4,
			0x00,
			0x14,
			0x10,
			1,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
		)
		const sof2Four = Uint8Array.of(
			0xff,
			0xc2,
			0x00,
			0x14,
			8,
			0,
			8,
			0,
			8,
			4,
			1,
			0x11,
			0,
			2,
			0x11,
			0,
			3,
			0x11,
			0,
			4,
			0x11,
			0,
		)
		const sosDcFour = Uint8Array.of(0xff, 0xda, 0x00, 0x0e, 4, 1, 0, 2, 0, 3, 0, 4, 0, 0, 0, 0)
		const acScansFour = joinPDFBytes(
			[1, 2, 3, 4].map((comp) =>
				Uint8Array.of(0xff, 0xda, 0x00, 0x08, 1, comp, 0x00, 1, 63, 0, 0x00),
			),
		)
		// Progressive SOF2 CMYK [0, 255, 255, 255] with APP14 transform=0 and without APP14.
		const dcCyan = Uint8Array.of(0xbf, 0xe0, 0x30, 0x18, 0x00)
		const progCmykAdobe0 = joinPDFBytes([
			Uint8Array.of(
				0xff,
				0xd8,
				0xff,
				0xee,
				0x00,
				0x0e,
				65,
				100,
				111,
				98,
				101,
				0,
				0,
				100,
				0,
				0,
				0,
				0,
			),
			Uint8Array.of(0xff, 0xdb, 0x00, 0x43, 0x00),
			qTable,
			dhtDC,
			dhtAC,
			sof2Four,
			sosDcFour,
			dcCyan,
			acScansFour,
			Uint8Array.of(0xff, 0xd9),
		])
		const progCmykBare = joinPDFBytes([
			Uint8Array.of(0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00),
			qTable,
			dhtDC,
			dhtAC,
			sof2Four,
			sosDcFour,
			dcCyan,
			acScansFour,
			Uint8Array.of(0xff, 0xd9),
		])
		// Progressive SOF2 YCCK [128, 0, 255, 255] with APP14 transform=2.
		const progYcck = joinPDFBytes([
			Uint8Array.of(
				0xff,
				0xd8,
				0xff,
				0xee,
				0x00,
				0x0e,
				65,
				100,
				111,
				98,
				101,
				0,
				0,
				100,
				0,
				0,
				0,
				2,
			),
			Uint8Array.of(0xff, 0xdb, 0x00, 0x43, 0x00),
			qTable,
			dhtDC,
			dhtAC,
			sof2Four,
			sosDcFour,
			Uint8Array.of(0x5f, 0xf0, 0x18, 0x00),
			acScansFour,
			Uint8Array.of(0xff, 0xd9),
		])

		const baseCyan0 = buildSolidBaselineJPEG([0, 255, 255, 255], 0)
		const baseCyan1 = buildSolidBaselineJPEG([0, 255, 255, 255], 1)
		const baseCyanBare = buildSolidBaselineJPEG([0, 255, 255, 255])
		const baseYcck = buildSolidBaselineJPEG([128, 0, 255, 255], 2)
		const baseHalfCyan0 = buildSolidBaselineJPEG([128, 255, 255, 255], 0)
		const smaskHalf = new Uint8Array(64).fill(128)

		const pageCount = 15
		const cmykPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{
					id: 2,
					body: encodeASCIIBytes(
						`<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${10 + i * 3} 0 R`).join(' ')}] /Count ${pageCount} >>`,
					),
				},
				// 0: Progressive CMYK APP14=0 with /Decode [1 0 ...] -> Cyan [0, 255, 255]
				{
					id: 10,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 11 0 R >> >> /Contents 12 0 R >>',
					),
				},
				buildPDFStreamObject(
					11,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
					progCmykAdobe0,
				),
				buildPDFStreamObject(12, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 1: Progressive CMYK APP14=0 with omitted /Decode -> Cyan [0, 255, 255]
				{
					id: 13,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 14 0 R >> >> /Contents 15 0 R >>',
					),
				},
				buildPDFStreamObject(
					14,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					progCmykAdobe0,
				),
				buildPDFStreamObject(15, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 2: Progressive YCCK APP14=2 with /Decode [1 0 ...] -> [0, ~174, 255]
				{
					id: 16,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 17 0 R >> >> /Contents 18 0 R >>',
					),
				},
				buildPDFStreamObject(
					17,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
					progYcck,
				),
				buildPDFStreamObject(18, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 3: Progressive YCCK APP14=2 with omitted /Decode -> matches page 2
				{
					id: 19,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 20 0 R >> >> /Contents 21 0 R >>',
					),
				},
				buildPDFStreamObject(
					20,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					progYcck,
				),
				buildPDFStreamObject(21, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 4: Progressive CMYK bare (no APP14) with /Decode [1 0 ...] -> Cyan [0, 255, 255]
				{
					id: 22,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 23 0 R >> >> /Contents 24 0 R >>',
					),
				},
				buildPDFStreamObject(
					23,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
					progCmykBare,
				),
				buildPDFStreamObject(24, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 5: Progressive CMYK bare (no APP14) with omitted /Decode -> Black [0, 0, 0]
				{
					id: 25,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 26 0 R >> >> /Contents 27 0 R >>',
					),
				},
				buildPDFStreamObject(
					26,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					progCmykBare,
				),
				buildPDFStreamObject(27, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 6: Baseline CMYK APP14=0 with /Decode [1 0 ...] -> Cyan [0, 255, 255]
				{
					id: 28,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 29 0 R >> >> /Contents 30 0 R >>',
					),
				},
				buildPDFStreamObject(
					29,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
					baseCyan0,
				),
				buildPDFStreamObject(30, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 7: Baseline CMYK APP14=0 with /Decode [1 0 ...] + /Mask on raw [0, 255, 255, 255] -> White [255, 255, 255]
				{
					id: 31,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 32 0 R >> >> /Contents 33 0 R >>',
					),
				},
				buildPDFStreamObject(
					32,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0] /Mask [0 0 250 255 250 255 250 255]',
					baseCyan0,
				),
				buildPDFStreamObject(33, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 8: Baseline CMYK APP14=1 with /Decode [1 0 ...] -> Cyan [0, 255, 255]
				{
					id: 34,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 35 0 R >> >> /Contents 36 0 R >>',
					),
				},
				buildPDFStreamObject(
					35,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
					baseCyan1,
				),
				buildPDFStreamObject(36, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 9: Baseline CMYK APP14=1 with omitted /Decode -> Black [0, 0, 0]
				{
					id: 37,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 38 0 R >> >> /Contents 39 0 R >>',
					),
				},
				buildPDFStreamObject(
					38,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					baseCyan1,
				),
				buildPDFStreamObject(39, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 10: Baseline YCCK APP14=2 with /Decode [1 0 ...] -> matches progressive YCCK
				{
					id: 40,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 41 0 R >> >> /Contents 42 0 R >>',
					),
				},
				buildPDFStreamObject(
					41,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
					baseYcck,
				),
				buildPDFStreamObject(42, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 11: Baseline CMYK bare (no APP14) with /Decode [1 0 ...] + /Mask -> White [255, 255, 255]
				{
					id: 43,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 44 0 R >> >> /Contents 45 0 R >>',
					),
				},
				buildPDFStreamObject(
					44,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0] /Mask [0 0 250 255 250 255 250 255]',
					baseCyanBare,
				),
				buildPDFStreamObject(45, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 12: Baseline CMYK APP14=0 [0, 255, 255, 0] with explicit /Decode [0 1 ...] (overrides inverted default) -> Red [255, 0, 0]
				{
					id: 46,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 47 0 R >> >> /Contents 48 0 R >>',
					),
				},
				buildPDFStreamObject(
					47,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [0 1 0 1 0 1 0 1]',
					buildSolidBaselineJPEG([0, 255, 255, 0], 0),
				),
				buildPDFStreamObject(48, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 13: Baseline CMYK APP14=0 with /Decode [1 0 ...] + /SMask + /Matte [1 0 0 0] -> un-premultiplies to White [255, 255, 255]
				{
					id: 49,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 50 0 R >> >> /Contents 51 0 R >>',
					),
				},
				buildPDFStreamObject(
					50,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0] /SMask 60 0 R',
					baseHalfCyan0,
				),
				buildPDFStreamObject(51, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				// 14: Baseline CMYK bare (no APP14) with omitted /Decode -> Black [0, 0, 0]
				{
					id: 52,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 53 0 R >> >> /Contents 54 0 R >>',
					),
				},
				buildPDFStreamObject(
					53,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					baseCyanBare,
				),
				buildPDFStreamObject(54, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
				buildPDFStreamObject(
					60,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Matte [1 0 0 0]',
					smaskHalf,
				),
			],
			1,
		)
		const doc = await createPDFDocument(cmykPdf)
		const renderedPages = await Promise.all(
			Array.from(
				{ length: pageCount },
				async (_, index) =>
					(await createPDFPageRenderer(await doc.page(index), { width: 8, height: 8 }).render())
						.pixels,
			),
		)

		expect(renderedPages[0]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 255, 255))
		expect(renderedPages[1]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 255, 255))
		expect(renderedPages[6]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 255, 255))
		expect(renderedPages[0]).toStrictEqual(renderedPages[6])
		expect(renderedPages[1]).toStrictEqual(renderedPages[6])
		expect(renderedPages[2]?.[0]).toBe(0)
		expect(renderedPages[2]?.[1]).toBeGreaterThanOrEqual(170)
		expect(renderedPages[2]?.[1]).toBeLessThanOrEqual(178)
		expect(renderedPages[2]?.[2]).toBe(255)
		expect(renderedPages[2]).toStrictEqual(renderedPages[10])
		expect(renderedPages[3]).toStrictEqual(renderedPages[10])
		expect(renderedPages[4]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 255, 255))
		expect(renderedPages[5]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 0, 0))
		expect(renderedPages[7]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(255, 255, 255))
		expect(renderedPages[8]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 255, 255))
		expect(renderedPages[9]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 0, 0))
		expect(renderedPages[11]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(255, 255, 255))
		expect(renderedPages[12]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(255, 0, 0))
		expect(renderedPages[13]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(255, 255, 255))
		expect(renderedPages[14]?.subarray(0, 3)).toStrictEqual(Uint8Array.of(0, 0, 0))

		// 4-channel raster() byte cap refusal maps ImageError(LIMIT) -> PDFError(LIMIT) where 3-channel fits.
		const sof24x24 = buildSyntheticJPEGFrame(24, 24, 4)
		const limitPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				buildPDFStreamObject(
					4,
					'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode',
					sof24x24,
				),
				buildPDFStreamObject(5, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im Do Q')),
			],
			1,
		)
		const tightDoc = await createPDFDocument(limitPdf, { limits: { stream: { bytes: 2048 } } })
		const tightPage = await tightDoc.page(0)
		await expect(
			createPDFPageRenderer(tightPage, { width: 8, height: 8 }).render(),
		).rejects.toMatchObject({
			code: 'LIMIT',
		})
	})
})
