import * as entry from '@src/core'
import { describe, expect, it } from 'vitest'

describe('src core entry', () => {
	it('exports the core sources, document, renderer, decoders, errors, and factories', () => {
		expect(Object.keys(entry)).toEqual(
			expect.arrayContaining([
				'PDF_DEFAULT_LIMITS',
				'PDF_ERROR_CODES',
				'PDFError',
				'isPDFError',
				'PDFMemorySource',
				'PDFHTTPSource',
				'PDFMeteredSource',
				'PDFInflater',
				'PDFFontProgram',
				'PDFDocument',
				'PDFPage',
				'PDFJPEGDecoder',
				'PDFPageRenderer',
				'createPDFMemorySource',
				'createPDFHTTPSource',
				'createPDFDocument',
				'createPDFPageRenderer',
				'computePDFGrid',
				'encodePDFPNG',
				'resolvePDFLimits',
				'PDF_MAX_GRAPHICS_DEPTH',
				'PDF_MAX_CMAP_ENTRIES',
				'parsePDFColorSpace',
				'parsePDFCFFFont',
				'parsePDFType1Font',
				'parsePDFTrueTypeFont',
				'parsePDFToUnicodeOffset',
				'convertPDFColorToRGB',
				'buildPDFClipRegion',
				'buildPDFDecodedImage',
				'strokePDFContours',
				'rasterizePDFContoursIntoStrip',
				'compositePDFImageIntoStrip',
				'readPDFInflateBits',
				'readPDFInflateSymbol',
				'scanPDFCMapTokens',
				'findPDFCMapRunEnd',
			]),
		)
	})

	it('keeps engine internals and removed wrappers off the barrel', () => {
		const names = Object.keys(entry)
		for (const removed of [
			'openPDF',
			'renderPDFPage',
			'streamPDFStrips',
			'extractPDFScannedImage',
			'decodePDFJPEG',
			'decodePDFStream',
			'inflateZlib',
			'decodeLZW',
			'parseXRefTable',
			'DEFAULT_PDF_LIMITS',
		]) {
			expect(names).not.toContain(removed)
		}
	})
})
