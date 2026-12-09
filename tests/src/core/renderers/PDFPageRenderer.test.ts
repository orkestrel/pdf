import {
	createPDFDocument,
	createPDFPageRenderer,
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
	buildSyntheticJPEGFrame,
	captureThrown,
	decodeRGB24PNGForTest,
	deflateZlibWeb,
	encodeASCIIBytes,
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
		expect(decodeRGB24PNGForTest(await raster.png()).pixels).toStrictEqual(raster.pixels)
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
})
