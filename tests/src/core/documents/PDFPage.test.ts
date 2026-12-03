import { createPDFDocument, PDFPage } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildClassicPDF, buildPDFStreamObject, encodeASCIIBytes } from '../../../setup.js'

describe('PDFPage', () => {
	it('concatenates multi-stream /Contents arrays and resolves resources', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [12 12 600 780] /Contents [4 0 R 5 0 R] >>',
					),
				},
				buildPDFStreamObject(4, '', encodeASCIIBytes('q')),
				buildPDFStreamObject(5, '', encodeASCIIBytes('Q')),
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const page = await doc.page(0)
		expect(page).toBeInstanceOf(PDFPage)
		expect(page.document).toBe(doc)
		expect(page.width).toBe(588)
		expect(page.height).toBe(768)
		expect(await page.resources()).toBeUndefined()
		expect(new TextDecoder().decode(await page.contents())).toBe('q\nQ')
	})

	it('rejects pages exceeding the per-page content stream cap', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [4 0 R 5 0 R] >>',
					),
				},
				buildPDFStreamObject(4, '', encodeASCIIBytes('q')),
				buildPDFStreamObject(5, '', encodeASCIIBytes('Q')),
			],
			1,
		)
		const doc = await createPDFDocument(pdf, { limits: { contents: 1 } })
		const page = await doc.page(0)
		await expect(page.contents()).rejects.toMatchObject({ code: 'LIMIT' })
	})
})
