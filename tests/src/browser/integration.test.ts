import { createPDFDocument, createPDFPageRenderer } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildClassicPDF, buildPDFStreamObject, encodeASCIIBytes } from '../../setup.js'

describe('browser PDF rendering integration', () => {
	it('renders vector PDFs and decodes emitted PNGs via browser createImageBitmap', async () => {
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 128 128] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
					),
				},
				{ id: 4, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
				buildPDFStreamObject(
					5,
					'',
					encodeASCIIBytes(
						'0.2 0.4 0.8 rg\n16 16 96 96 re f\n1 1 1 rg\nBT /F1 24 Tf 32 56 Td (OK) Tj ET\n',
					),
				),
			],
			1,
		)
		const doc = await createPDFDocument(pdf)
		const page = await doc.page(0)
		const renderer = createPDFPageRenderer(page, { width: 128, height: 128 })
		const strips = []
		for await (const strip of renderer.strips()) {
			strips.push(strip)
		}
		expect(strips.length).toBe(2)

		const raster = await renderer.render()
		expect(raster.peak).toBe(128 * 64 * 3)
		const png = await raster.png()
		const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }))
		expect(bitmap.width).toBe(128)
		expect(bitmap.height).toBe(128)
		bitmap.close()
	})
})
