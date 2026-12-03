import { createPDFMemorySource, PDFMeteredSource } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('PDFMeteredSource', () => {
	it('tracks cumulative read calls, fetched bytes, and source fraction', async () => {
		const metered = new PDFMeteredSource(createPDFMemorySource(new Uint8Array(100)))
		expect(metered.metrics).toStrictEqual({ calls: 0, bytes: 0, size: 100, fraction: 0 })
		await metered.read(0, 10)
		await metered.read(50, 15)
		expect(metered.metrics).toStrictEqual({ calls: 2, bytes: 25, size: 100, fraction: 0.25 })
	})
})
