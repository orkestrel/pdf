import { isPDFNodeJob, isPDFNodeJobSource } from '@src/server'
import { describe, expect, it } from 'vitest'

describe('isPDFNodeJobSource', () => {
	it('accepts core sources and a path source with a valid piece', () => {
		expect(isPDFNodeJobSource({ via: 'bytes', bytes: new Uint8Array(4) })).toBe(true)
		expect(isPDFNodeJobSource({ via: 'url', url: 'https://example.com/a.pdf' })).toBe(true)
		expect(isPDFNodeJobSource({ via: 'path', path: 'document.pdf' })).toBe(true)
		expect(isPDFNodeJobSource({ via: 'path', path: 'document.pdf', piece: 4096 })).toBe(true)
	})

	it('refuses an empty path, a bad piece, and a blob source', () => {
		expect(isPDFNodeJobSource({ via: 'path', path: '' })).toBe(false)
		expect(isPDFNodeJobSource({ via: 'path', path: 7 })).toBe(false)
		expect(isPDFNodeJobSource({ via: 'path', path: 'a.pdf', piece: -1 })).toBe(false)
		expect(isPDFNodeJobSource({ via: 'blob', blob: new Blob([]) })).toBe(false)
		expect(isPDFNodeJobSource(null)).toBe(false)
	})

	it('returns false for a throwing getter and a revoked proxy', () => {
		const revoked = Proxy.revocable({}, {})
		revoked.revoke()
		expect(
			isPDFNodeJobSource({
				via: 'path',
				get path(): unknown {
					throw new Error('throwing path')
				},
			}),
		).toBe(false)
		expect(isPDFNodeJobSource(revoked.proxy)).toBe(false)
	})
})

describe('isPDFNodeJob', () => {
	it('accepts a job over a path source and refuses one over a blob source', () => {
		const source = { via: 'path', path: 'document.pdf' }
		expect(isPDFNodeJob({ operation: 'count', source })).toBe(true)
		expect(isPDFNodeJob({ operation: 'profile', source, index: 3 })).toBe(true)
		expect(isPDFNodeJob({ operation: 'profile', source, index: 1.5 })).toBe(false)
		expect(isPDFNodeJob({ operation: 'count', source: { via: 'blob', blob: new Blob([]) } })).toBe(
			false,
		)
	})
})
