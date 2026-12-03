import { createPDFDocument, createPDFPageRenderer, PDFPageRenderer } from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildMinimalCFFFont,
	buildMinimalGrayJPEG,
	buildMinimalTrueTypeSFNT,
	buildPDFStreamObject,
	buildSimpleBlankPDF,
	captureThrown,
	decodeRGB24PNGForTest,
	deflateZlibWeb,
	encodeASCIIBytes,
} from '../../../setup.js'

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
		expect(scan1?.encoding).toBe('jpeg')
		expect(scan1?.encoding === 'jpeg' ? scan1.jpeg : undefined).toStrictEqual(jpeg)
		const scan2 = await createPDFPageRenderer(await document.page(1)).scan()
		expect(scan2?.encoding).toBe('decoded')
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

	it('refuses render, strips, and scan with ABORT once the signal aborts', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		const controller = new AbortController()
		controller.abort(new Error('Stop render'))
		const renderer = createPDFPageRenderer(page)
		await expect(renderer.render(controller.signal)).rejects.toMatchObject({ code: 'ABORT' })
		await expect(renderer.strips(controller.signal).next()).rejects.toMatchObject({ code: 'ABORT' })
		await expect(renderer.scan(controller.signal)).rejects.toMatchObject({ code: 'ABORT' })
	})
})
