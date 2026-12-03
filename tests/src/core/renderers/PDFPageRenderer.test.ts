import { openPDF, PDFPageRenderer } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildClassicPDF, buildPDFStreamObject, encodeASCIIBytes } from '../../../setup.js'

describe('PDFPageRenderer', () => {
	it('prepares and streams 64-row strips bounded by peakStripBytes', async () => {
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
		const doc = await openPDF(pdf)
		const page = await doc.page(0)
		const renderer = new PDFPageRenderer(page, 128, 256, 64)
		expect(renderer.peakStripBytes).toBe(128 * 64 * 3)
		await renderer.prepare()
		const strips = []
		for await (const strip of renderer.strips()) {
			strips.push(strip)
		}
		expect(strips.length).toBe(4)
		expect(strips[0]?.y).toBe(0)
		expect(strips[3]?.y).toBe(192)
		expect(strips[0]?.pixels[0]).toBe(255)
		expect(strips[1]?.pixels[(0 * 128 + 64) * 3]).toBe(255)
		expect(strips[1]?.pixels[(0 * 128 + 64) * 3 + 1]).toBe(0)
	})
})
