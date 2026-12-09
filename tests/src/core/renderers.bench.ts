import { createPDFDocument, createPDFPageRenderer, executePDFJob } from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildPDFStreamObject,
	buildSyntheticJPEGFrame,
	encodeASCIIBytes,
} from '../../setup.js'

const LARGE_PAGE_PDF = buildClassicPDF(
	[
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
		{
			id: 3,
			body: encodeASCIIBytes(
				'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 1191] /Contents 4 0 R >>',
			),
		},
		buildPDFStreamObject(4, '', encodeASCIIBytes('0.2 0.4 0.8 rg 100 100 642 991 re f')),
	],
	1,
)

const LETTER_300_JPEG = buildSyntheticJPEGFrame(2550, 3300, 1)
const SCAN_300_PDF = buildClassicPDF(
	[
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
		{
			id: 3,
			body: encodeASCIIBytes(
				'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> /Font << /F1 6 0 R >> >> /Contents 5 0 R >>',
			),
		},
		buildPDFStreamObject(
			4,
			'/Type /XObject /Subtype /Image /Width 2550 /Height 3300 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter [/DCTDecode]',
			LETTER_300_JPEG,
		),
		buildPDFStreamObject(
			5,
			'',
			encodeASCIIBytes(
				`${'1 '.repeat(5000)}q 612 0 0 792 0 0 cm /Im0 Do Q BT 3 Tr /F1 12 Tf 10 100 Td (OCR) Tj ET`,
			),
		),
		{ id: 6, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
	],
	1,
)

describe('PDF renderer benchmarks', () => {
	it('benchmarks strip-streamed png job on a 2400x3200 page', async ({ bench }) => {
		const result =
			await bench('executePDFJob png strip-streamed (2400x3200, rows=128)', async () => {
				const outcome = await executePDFJob(
					{
						operation: 'png',
						source: { via: 'bytes', bytes: LARGE_PAGE_PDF },
						index: 0,
						render: { width: 2400, height: 3200, rows: 128 },
					},
					LARGE_PAGE_PDF,
				)
				expect('code' in outcome).toBe(false)
			}).run({ iterations: 3, warmupIterations: 1 })
		expect(result.name).toContain('strip-streamed')
	})

	it('benchmarks scan() on a 300-DPI 2550x3300 Letter JPEG with 5000 numeric tokens and Tr 3 OCR', async ({
		bench,
	}) => {
		const result =
			await bench('PDFPageRenderer.scan 300-DPI 2550x3300 Letter JPEG (5000 tokens + Tr 3 OCR)', async () => {
				const doc = await createPDFDocument(SCAN_300_PDF)
				const page = await doc.page(0)
				const scanned = await createPDFPageRenderer(page).scan()
				expect(scanned?.format).toBe('jpeg')
			}).run({ iterations: 5, warmupIterations: 1 })
		expect(result.name).toContain('300-DPI')
	})
})
