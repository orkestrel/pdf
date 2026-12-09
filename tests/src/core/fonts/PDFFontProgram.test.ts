import type { PDFResolvedFont } from '@src/core'
import { PDFFontProgram } from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildMinimalCFFFont,
	buildMinimalTrueTypeSFNT,
	captureThrown,
	encodeASCIIBytes,
	joinPDFBytes,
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

	it('bounds a 16-level binary CFF callgsubr DAG bomb under the 8192-step budget', () => {
		// 16 global subroutines: gsubr[i] calls gsubr[i+1] twice -> 2^15 = 32,768 leaf hlineto ops without budget.
		const gsubrs: Array<Uint8Array<ArrayBuffer>> = []
		for (let i = 0; i < 15; i += 1) {
			// bias = 107; target index (i + 1) -> operand = (i + 1) - 107 -> encoded byte = operand + 139 = i + 33.
			gsubrs.push(Uint8Array.of(i + 33, 29, i + 33, 29, 11))
		}
		// Leaf gsubr[15]: 1 hlineto return.
		gsubrs.push(Uint8Array.of(140, 6, 11))
		const gsubrOffsets = [1]
		for (const sub of gsubrs) gsubrOffsets.push((gsubrOffsets.at(-1) ?? 1) + sub.length)
		const gsubrIndex = joinPDFBytes([
			Uint8Array.of(0, gsubrs.length, 1, ...gsubrOffsets),
			...gsubrs,
		])
		const nameIndex = Uint8Array.of(0, 1, 1, 1, 2, 65)
		const strIndex = Uint8Array.of(0, 0)
		const charset = Uint8Array.of(0, 0, 34)
		// Glyph 'A' (GID 1): 0 0 rmoveto, call gsubr[0] (byte 32 = -107 + bias 107 = 0), endchar.
		const cs0 = Uint8Array.of(14)
		const cs1 = Uint8Array.of(139, 139, 21, 32, 29, 14)
		const csIndex = Uint8Array.of(
			0,
			2,
			1,
			1,
			1 + cs0.length,
			1 + cs0.length + cs1.length,
			...cs0,
			...cs1,
		)
		const header = Uint8Array.of(1, 0, 4, 1)
		// Top DICT uses 2-byte ints (28 hi lo) so offsets > 107 encode cleanly.
		const prefixLen = header.length + nameIndex.length + 13 + strIndex.length + gsubrIndex.length
		const charsetOff = prefixLen
		const csOff = prefixLen + charset.length
		const topDict = Uint8Array.of(
			28,
			(charsetOff >>> 8) & 0xff,
			charsetOff & 0xff,
			15,
			28,
			(csOff >>> 8) & 0xff,
			csOff & 0xff,
			17,
		)
		const topIndex = Uint8Array.of(0, 1, 1, 1, 1 + topDict.length, ...topDict)
		const cff = joinPDFBytes([header, nameIndex, topIndex, strIndex, gsubrIndex, charset, csIndex])
		const program = new PDFFontProgram(cff)
		const outline = program.outline(font, 65)
		expect(outline.length).toBeGreaterThan(0)
		expect(outline.length).toBeLessThan(8192)
	})
})
