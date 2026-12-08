import { createPDFInMemorySource, PDFInMemorySource } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('PDFInMemorySource', () => {
	it('reads bounded byte slices without sharing the caller backing array', async () => {
		const raw = new Uint8Array([10, 20, 30, 40, 50])
		const source = createPDFInMemorySource(raw)
		expect(source).toBeInstanceOf(PDFInMemorySource)
		expect(source.size).toBe(5)
		const slice = await source.read(1, 3)
		expect(slice).toStrictEqual(new Uint8Array([20, 30, 40]))
		slice[0] = 99
		expect(raw[1]).toBe(20)
	})

	it('rejects out-of-bounds reads with SOURCE and aborted signals with ABORT', async () => {
		const source = new PDFInMemorySource(new Uint8Array([1, 2]))
		await expect(source.read(1, 4)).rejects.toMatchObject({ code: 'SOURCE' })
		await expect(source.read(-1, 1)).rejects.toMatchObject({ code: 'SOURCE' })
		await expect(source.read(0, 1, AbortSignal.abort('stop'))).rejects.toMatchObject({
			code: 'ABORT',
		})
	})
})
