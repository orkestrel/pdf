import { isPDFWebJob, isPDFWebJobSource } from '@src/browser'
import { describe, expect, it } from 'vitest'

describe('isPDFWebJobSource', () => {
	it('accepts core sources and a blob source over a real Blob', () => {
		expect(isPDFWebJobSource({ via: 'bytes', bytes: new Uint8Array(4) })).toBe(true)
		expect(isPDFWebJobSource({ via: 'url', url: 'https://example.com/a.pdf' })).toBe(true)
		expect(isPDFWebJobSource({ via: 'blob', blob: new Blob([]) })).toBe(true)
		expect(isPDFWebJobSource({ via: 'blob', blob: new File([], 'a.pdf'), piece: 1024 })).toBe(true)
	})

	it('refuses a blob source without a Blob, with a bad piece, or a path source', () => {
		expect(isPDFWebJobSource({ via: 'blob', blob: new Uint8Array(4) })).toBe(false)
		expect(isPDFWebJobSource({ via: 'blob', blob: new Blob([]), piece: 0 })).toBe(false)
		expect(isPDFWebJobSource({ via: 'blob', blob: new Blob([]), piece: 1.5 })).toBe(false)
		expect(isPDFWebJobSource({ via: 'path', path: 'a.pdf' })).toBe(false)
		expect(isPDFWebJobSource(undefined)).toBe(false)
	})

	it('returns false for a throwing getter and a revoked proxy', () => {
		const revoked = Proxy.revocable({}, {})
		revoked.revoke()
		expect(
			isPDFWebJobSource({
				via: 'blob',
				get blob(): unknown {
					throw new Error('throwing blob')
				},
			}),
		).toBe(false)
		expect(isPDFWebJobSource(revoked.proxy)).toBe(false)
	})
})

describe('isPDFWebJob', () => {
	it('accepts a job over a blob source and refuses one over a path source', () => {
		const blob = new Blob([])
		expect(isPDFWebJob({ operation: 'count', source: { via: 'blob', blob } })).toBe(true)
		expect(isPDFWebJob({ operation: 'png', source: { via: 'blob', blob }, index: 0 })).toBe(true)
		expect(isPDFWebJob({ operation: 'png', source: { via: 'blob', blob } })).toBe(false)
		expect(isPDFWebJob({ operation: 'count', source: { via: 'path', path: 'a.pdf' } })).toBe(false)
	})
})
