import {
	applyPNGPredictor,
	applyTIFFPredictor,
	decodeASCII85,
	decodeASCIIHex,
	decodeLZW,
	decodePDFStream,
	inflatePDFRaw,
	inflateZlib,
	isPDFError,
	openPDF,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildCyclicPagesPDF,
	buildCyclicPrevPDF,
	buildEncryptedPDF,
	buildJavaScriptPDF,
	buildObjStmPDF,
	buildPDFStreamObject,
	buildSimpleBlankPDF,
	buildXRefStreamPDF,
	captureThrown,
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
})
