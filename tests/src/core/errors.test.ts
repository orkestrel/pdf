import { isPDFError, PDF_ERROR_BRAND, PDF_ERROR_CODES, PDFError } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('PDFError and isPDFError', () => {
	it('records code, context, cause, and global brand on construction', () => {
		const cause = new Error('root failure')
		const err = new PDFError('Invalid PDF.', {
			code: 'FORMAT',
			context: { offset: 12 },
			cause,
		})
		expect(err).toBeInstanceOf(Error)
		expect(err.name).toBe('PDFError')
		expect(err.code).toBe('FORMAT')
		expect(err.context).toStrictEqual({ offset: 12 })
		expect(err.cause).toBe(cause)
		expect(isPDFError(err)).toBe(true)
	})

	it('recognizes all declared PDFError codes, subclasses, and rejects unbranded or spoofed values', () => {
		class DerivedPDFError extends PDFError {
			readonly detail = 'derived'
		}
		for (const code of PDF_ERROR_CODES) {
			expect(isPDFError(new PDFError('fail', { code }))).toBe(true)
			expect(isPDFError(new DerivedPDFError('derived fail', { code }))).toBe(true)
		}
		const spoof = Object.assign(new Error('spoof'), { code: 'FORMAT' })
		expect(isPDFError(spoof)).toBe(false)
		const plain = { [PDF_ERROR_BRAND]: true, code: 'FORMAT' }
		expect(isPDFError(plain)).toBe(false)
		const proxied = new Proxy(new PDFError('real', { code: 'LIMIT' }), {})
		expect(isPDFError(proxied)).toBe(false)
	})
})
