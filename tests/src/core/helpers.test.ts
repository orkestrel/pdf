import {
	applyPNGPredictor,
	applyTIFFPredictor,
	computePDFCRC32,
	computePDFGrid,
	computePDFPageTransform,
	decodeASCII85,
	decodeASCIIHex,
	decodeLZW,
	decodePDFStream,
	encodePDFPNG,
	extractPDFScannedImage,
	inflatePDFRaw,
	inflateZlib,
	isPDFError,
	openPDF,
	renderPDFPage,
	streamPDFStrips,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildCyclicPagesPDF,
	buildCyclicPrevPDF,
	buildEncryptedPDF,
	buildJavaScriptPDF,
	buildMinimalCFFFont,
	buildMinimalGrayJPEG,
	buildMinimalTrueTypeSFNT,
	buildObjStmPDF,
	buildPDFStreamObject,
	buildSimpleBlankPDF,
	buildXRefStreamPDF,
	captureThrown,
	decodeRGB24PNGForTest,
	deflateZlibWeb,
	encodeASCIIBytes,
	encodeLZWTest,
} from '../../setup.js'

describe('core PDF decoders, predictors, and openPDF', () => {
	it('inflates stored, fixed, and dynamic deflate/zlib streams', async () => {
		const stored = Uint8Array.of(0x78, 0x01, 1, 2, 0, 0xfd, 0xff, 7, 9)
		expect(inflateZlib(stored)).toStrictEqual(Uint8Array.of(7, 9))
		expect(inflatePDFRaw(stored.subarray(2))).toStrictEqual(Uint8Array.of(7, 9))
		const payload = encodeASCIIBytes('Orkestrel PDF M1 '.repeat(128))
		const compressed = await deflateZlibWeb(payload)
		expect(inflateZlib(compressed)).toStrictEqual(payload)
	})

	it('throws LIMIT mid-stream for decompression bombs exceeding byte or ratio caps', async () => {
		const bigZeros = new Uint8Array(512 * 1024)
		const compressed = await deflateZlibWeb(bigZeros)
		const byteErr = captureThrown(() => inflateZlib(compressed, { maxBytes: 32_768 }))
		expect(isPDFError(byteErr)).toBe(true)
		expect(byteErr).toMatchObject({ code: 'LIMIT' })
		const ratioErr = captureThrown(() =>
			inflateZlib(compressed, { maxBytes: 64 * 1024 * 1024, maxRatio: 10, ratioFloor: 1024 }),
		)
		expect(isPDFError(ratioErr)).toBe(true)
		expect(ratioErr).toMatchObject({ code: 'LIMIT' })
	})

	it('decodes ASCIIHexDecode, ASCII85Decode, and LZWDecode (EarlyChange 1 and 0)', () => {
		expect(decodeASCIIHex(encodeASCIIBytes('48 65 6c 6c 6f>'))).toStrictEqual(
			encodeASCIIBytes('Hello'),
		)
		expect(decodeASCII85(encodeASCIIBytes('87cURD]j~>'))).toStrictEqual(encodeASCIIBytes('Hello '))
		expect(decodeASCII85(encodeASCIIBytes('z~>'))).toStrictEqual(new Uint8Array([0, 0, 0, 0]))
		const lzwSource = Uint8Array.from(
			{ length: 1500 },
			(_, index) => (index * 13 + (index >>> 4)) & 255,
		)
		expect(decodeLZW(encodeLZWTest(lzwSource, 1), 1)).toStrictEqual(lzwSource)
		expect(decodeLZW(encodeLZWTest(lzwSource, 0), 0)).toStrictEqual(lzwSource)
		// Multi-filter pipeline ASCII85 -> ASCIIHex
		const multiStream = {
			category: 'stream' as const,
			dict: new Map([
				[
					'Filter',
					[
						{ category: 'name' as const, value: 'ASCII85Decode' },
						{ category: 'name' as const, value: 'ASCIIHexDecode' },
					],
				],
			]),
			raw: encodeASCIIBytes('0etOA2)[~>'), // ASCII85 of '123456>'
		}
		expect(decodePDFStream(multiStream)).toStrictEqual(Uint8Array.of(0x12, 0x34, 0x56))
	})

	it('applies PNG predictors 10-15 and TIFF predictor 2', () => {
		// PNG rows: [0=None: 1,2], [1=Sub: 3,1 -> 3,4], [2=Up: 1,1 -> 4,5], [3=Avg: 1,1 -> 3,3], [4=Paeth: 1,1 -> 4,4]
		const pngEncoded = Uint8Array.of(0, 1, 2, 1, 3, 1, 2, 1, 1, 3, 1, 1, 4, 1, 1)
		expect(
			applyPNGPredictor(pngEncoded, { predictor: 15, colors: 1, bitsPerComponent: 8, columns: 2 }),
		).toStrictEqual(Uint8Array.of(1, 2, 3, 4, 4, 5, 3, 5, 4, 6))
		// TIFF predictor 2 (8-bit RGB, 2 pixels)
		expect(
			applyTIFFPredictor(Uint8Array.of(10, 20, 30, 5, 250, 1), {
				predictor: 2,
				colors: 3,
				bitsPerComponent: 8,
				columns: 2,
			}),
		).toStrictEqual(Uint8Array.of(10, 20, 30, 15, 14, 31))
	})

	it('opens PDF 1.5 XRef streams, ObjStm compressed objects, and inherited page attributes', async () => {
		const doc = await openPDF(buildObjStmPDF())
		expect(doc.version).toBe('1.5')
		expect(doc.count).toBe(1)
		const p = await doc.page(0)
		expect(p.width).toBe(400)
		expect(p.height).toBe(500)
		expect(new TextDecoder().decode(await p.contents())).toBe('BT (OBJSTM) ET')

		const inheritedPdf = buildXRefStreamPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{
					id: 2,
					body: encodeASCIIBytes(
						'<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] /Rotate 90 /Resources << /Font << /F1 4 0 R >> >> >>',
					),
				},
				{
					id: 3,
					body: encodeASCIIBytes('<< /Type /Page /Parent 2 0 R /CropBox [10 20 510 720] >>'),
				},
				{ id: 4, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 >>') },
			],
			1,
		)
		const inheritedDoc = await openPDF(inheritedPdf)
		const inheritedPage = await inheritedDoc.page(0)
		expect(inheritedPage.rotate).toBe(90)
		expect(inheritedPage.width).toBe(700)
		expect(inheritedPage.height).toBe(500)
		expect((await inheritedPage.resources())?.has('Font')).toBe(true)
	})

	it('rejects encrypted, cyclic /Prev, cyclic /Pages, huge boxes, and keeps JavaScript inert', async () => {
		await expect(openPDF(buildEncryptedPDF())).rejects.toMatchObject({ code: 'ENCRYPTED' })
		await expect(openPDF(buildCyclicPrevPDF())).rejects.toMatchObject({ code: 'CYCLE' })
		const cyclePagesDoc = await openPDF(buildCyclicPagesPDF())
		await expect(cyclePagesDoc.page(0)).rejects.toMatchObject({ code: 'CYCLE' })
		const hugeBoxDoc = await openPDF(buildSimpleBlankPDF('[0 0 100000 100000]'))
		await expect(hugeBoxDoc.page(0)).rejects.toMatchObject({ code: 'LIMIT' })
		const jsDoc = await openPDF(buildJavaScriptPDF())
		const jsPage = await jsDoc.page(0)
		expect(new TextDecoder().decode(await jsPage.contents())).toContain('SAFE-BODY-OK')
		// Depth limit check on /Pages
		const deepPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{ id: 3, body: encodeASCIIBytes('<< /Type /Pages /Kids [4 0 R] /Count 1 >>') },
				{
					id: 4,
					body: encodeASCIIBytes('<< /Type /Page /Parent 3 0 R /MediaBox [0 0 100 100] >>'),
				},
			],
			1,
		)
		const limitedDoc = await openPDF(deepPdf, { limits: { maxPagesDepth: 1 } })
		await expect(limitedDoc.page(0)).rejects.toMatchObject({ code: 'LIMIT' })
		// Bomb flate PDF
		const bombCompressed = await deflateZlibWeb(new Uint8Array(256 * 1024))
		const bombPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', bombCompressed),
			],
			1,
		)
		const bombDoc = await openPDF(bombPdf, { limits: { maxStreamBytes: 16_384 } })
		const bombPage = await bombDoc.page(0)
		await expect(bombPage.contents()).rejects.toMatchObject({ code: 'LIMIT' })
	})

	it('computes 32-aligned Qwen3.5 vision grids and CropBox+Rotate transforms', () => {
		const fast = computePDFGrid(612, 792, { preset: 'fast' })
		expect(fast.width).toBe(480)
		expect(fast.height).toBe(640)
		expect(fast.tokens).toBe(300)

		const balanced = computePDFGrid(612, 792)
		expect(balanced.width % 32).toBe(0)
		expect(balanced.height % 32).toBe(0)
		expect(balanced.tokens).toBeLessThanOrEqual(512)

		const dense = computePDFGrid(612, 792, { preset: 'dense' })
		expect(dense.width).toBe(896)
		expect(dense.height).toBe(1152)
		expect(dense.tokens).toBe(1008)

		const byDpi = computePDFGrid(612, 792, { dpi: 72 })
		expect(byDpi.width % 32).toBe(0)
		expect(byDpi.height % 32).toBe(0)

		const t90 = computePDFPageTransform([10, 20, 110, 220], 90, 200, 100)
		expect(t90).toStrictEqual([0, 1, 1, 0, -20, -10])
	})

	it('encodes RGB24 pixels and streamed strips into round-trippable PNGs', async () => {
		expect(computePDFCRC32(encodeASCIIBytes('IEND'))).toBe(0xae426082)
		const width = 96
		const height = 160
		const pixels = Uint8Array.from({ length: width * height * 3 }, (_, idx) => (idx * 37) & 255)
		const png = await encodePDFPNG(width, height, pixels)
		const decoded = decodeRGB24PNGForTest(png)
		expect(decoded.width).toBe(width)
		expect(decoded.height).toBe(height)
		expect(decoded.pixels).toStrictEqual(pixels)
	})

	it('renders antialiased vector shapes, clipping, strokes, and rotated crop boxes within peak RAM bounds', async () => {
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
		const doc = await openPDF(pdf)
		const page = await doc.page(0)
		const raster = await renderPDFPage(page, { width: 640, height: 640 })
		const fullBytes = 640 * 640 * 3
		expect(raster.width).toBe(640)
		expect(raster.height).toBe(640)
		expect(raster.channels).toBe(3)
		expect(raster.peakStripBytes).toBeLessThanOrEqual(fullBytes / 10)
		// Outside clipped rect must stay white (255, 255, 255), center must have stroked dark line
		expect(raster.pixels[0]).toBe(255)
		expect(raster.pixels[1]).toBe(255)
		expect(raster.pixels[2]).toBe(255)
		const midIdx = (320 * 640 + 320) * 3
		expect(raster.pixels[midIdx]).toBe(0)
		const png = await raster.png()
		expect(decodeRGB24PNGForTest(png).pixels).toStrictEqual(raster.pixels)
	})

	it('extracts scanned JPEG passthrough and composites Flate/Sub/SMask/Indexed/CMYK onto white', async () => {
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
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>') },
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
			],
			1,
		)
		const doc = await openPDF(pdf)
		const scan1 = await extractPDFScannedImage(await doc.page(0))
		expect(scan1?.encoding).toBe('jpeg')
		expect(scan1?.jpeg).toStrictEqual(jpeg)

		const scan2 = await extractPDFScannedImage(await doc.page(1))
		expect(scan2?.encoding).toBe('decoded')
		// Corner (0,0) has SMask=0 -> white #FFFFFF; center (8,8) has SMask=255 -> (200,50,25)
		expect(scan2?.pixels.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 255, 255))
		const center = (8 * w2 + 8) * 3
		expect(scan2?.pixels.slice(center, center + 3)).toStrictEqual(Uint8Array.of(200, 50, 25))
	})

	it('renders embedded TrueType FontFile2, CFF FontFile3, and fallback Standard-14 Helvetica glyphs', async () => {
		const sfnt = buildMinimalTrueTypeSFNT()
		const cff = buildMinimalCFFFont()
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
				buildPDFStreamObject(10, '', sfnt),
				buildPDFStreamObject(11, '/Subtype /Type1C', cff),
			],
			1,
		)
		const doc = await openPDF(pdf)
		const page = await doc.page(0)
		const raster = await renderPDFPage(page, { width: 200, height: 100 })
		// TrueType 'A' box at x=14..34, y=52..80 -> pixel (24, 65) must be black (0)
		const ttIdx = (65 * 200 + 24) * 3
		expect(raster.pixels[ttIdx]).toBe(0)
		// CFF 'A' box at x=60..80, y=52..80 -> pixel (70, 65) must be black (0)
		const cffIdx = (65 * 200 + 70) * 3
		expect(raster.pixels[cffIdx]).toBe(0)
		// Standard-14 Helvetica 'HI' at x=110..145 -> non-white pixels present in region
		let darkCount = 0
		for (let y = 50; y < 85; y += 1) {
			for (let x = 110; x < 155; x += 1) {
				darkCount += (raster.pixels[(y * 200 + x) * 3] ?? 255) < 200 ? 1 : 0
			}
		}
		expect(darkCount).toBeGreaterThan(20)
	})

	it('aborts renderPDFPage and streamPDFStrips with ABORT when signal is aborted', async () => {
		const doc = await openPDF(buildSimpleBlankPDF())
		const page = await doc.page(0)
		const controller = new AbortController()
		controller.abort(new Error('Stop render'))
		await expect(renderPDFPage(page, { signal: controller.signal })).rejects.toMatchObject({
			code: 'ABORT',
		})
		const gen = streamPDFStrips(page, { signal: controller.signal })
		await expect(gen.next()).rejects.toMatchObject({ code: 'ABORT' })
	})
})
