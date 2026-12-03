import { describe, expect, it } from 'vitest'
import { buildLargeMultiPagePDF, startRangeFixtureServer } from './setupServer.js'

describe('server test setup helpers', () => {
	it('builds a multi-page large PDF and serves byte ranges over localhost', async () => {
		const pdf = buildLargeMultiPagePDF(5, 4096)
		const server = await startRangeFixtureServer(pdf)
		try {
			const response = await fetch(server.url, { headers: { range: 'bytes=0-7' } })
			expect(response.status).toBe(206)
			expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('%PDF-1.4')
			expect(server.requests).toStrictEqual(['bytes=0-7'])
		} finally {
			await server.close()
		}
	})
})
