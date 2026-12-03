import type { PDFResolvedFont } from '@src/core'
import { PDFFontProgram } from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildMinimalCFFFont,
	buildMinimalTrueTypeSFNT,
	captureThrown,
	encodeASCIIBytes,
} from '../../../setup.js'

describe('PDFFontProgram', () => {
	const font: PDFResolvedFont = {
		composite: false,
		widths: { missing: 500, codes: new Map() },
		encoding: { names: new Map([[65, 'A']]), unicodes: new Map([[65, 65]]) },
	}

	it('extracts a TrueType glyph outline selected through the Unicode cmap', () => {
		const program = new PDFFontProgram(buildMinimalTrueTypeSFNT())
		expect(program.encoding).toBeUndefined()
		const outline = program.outline(font, 65)
		expect(outline.length).toBeGreaterThan(0)
		expect(outline[0]?.command).toBe('M')
	})

	it('extracts a CFF glyph outline selected through its glyph name', () => {
		const program = new PDFFontProgram(buildMinimalCFFFont())
		const outline = program.outline(font, 65)
		expect(outline.some((segment) => segment.command === 'L')).toBe(true)
	})

	it('answers an empty outline for a glyph the program lacks', () => {
		const program = new PDFFontProgram(buildMinimalTrueTypeSFNT())
		expect(
			program.outline({ ...font, encoding: { ...font.encoding, unicodes: new Map() } }, 9999),
		).toStrictEqual([])
	})

	it('refuses bytes no supported format accepts with UNSUPPORTED', () => {
		expect(captureThrown(() => new PDFFontProgram(new Uint8Array(0)))).toMatchObject({
			code: 'UNSUPPORTED',
		})
		expect(captureThrown(() => new PDFFontProgram(encodeASCIIBytes('%!short')))).toMatchObject({
			code: 'UNSUPPORTED',
		})
	})
})
