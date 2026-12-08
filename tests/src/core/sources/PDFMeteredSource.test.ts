import type { PDFMeteredSourceInterface } from '@src/core'
import { createPDFInMemorySource, PDFMeteredSource } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('PDFMeteredSource', () => {
	it('tracks cumulative read calls, fetched bytes, and source fraction in its profile', async () => {
		const metered: PDFMeteredSourceInterface = new PDFMeteredSource(
			createPDFInMemorySource(new Uint8Array(100)),
		)
		expect(metered.size).toBe(100)
		expect(metered.profile).toStrictEqual({ calls: 0, bytes: 0, size: 100, fraction: 0 })
		await metered.read(0, 10)
		await metered.read(50, 15)
		expect(metered.profile).toStrictEqual({ calls: 2, bytes: 25, size: 100, fraction: 0.25 })
	})

	it('reports a zero fraction over an empty source', () => {
		const metered = new PDFMeteredSource(createPDFInMemorySource(new Uint8Array(0)))
		expect(metered.profile.fraction).toBe(0)
	})
})
