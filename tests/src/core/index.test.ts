import * as entry from '@src/core'
import { describe, expect, it } from 'vitest'

describe('src core entry', () => {
	it('exports the core PDF sources, decoders, errors, and openPDF API', () => {
		expect(Object.keys(entry)).toEqual(
			expect.arrayContaining([
				'DEFAULT_PDF_LIMITS',
				'PDF_ERROR_CODES',
				'PDFError',
				'isPDFError',
				'PDFMemorySource',
				'PDFHTTPSource',
				'PDFMeteredSource',
				'PDFDocument',
				'PDFPage',
				'createPDFMemorySource',
				'createPDFHTTPSource',
				'openPDF',
				'inflateZlib',
				'inflatePDFRaw',
				'decodeASCIIHex',
				'decodeASCII85',
				'decodeLZW',
				'applyPNGPredictor',
				'applyTIFFPredictor',
				'decodePDFStream',
			]),
		)
	})
})
