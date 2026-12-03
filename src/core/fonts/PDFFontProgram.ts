import type {
	PDFCFFFontData,
	PDFFontProgramInterface,
	PDFMatrix,
	PDFOutline,
	PDFOutlineSegment,
	PDFResolvedFont,
	PDFTrueTypeFontData,
	PDFType1FontData,
} from '../types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import {
	PDF_CFF_STANDARD_STRINGS,
	PDF_GLYPH_NAME_UNICODE,
	PDF_STANDARD_ENCODING_NAMES,
} from '../constants.js'
import { PDFError } from '../errors.js'
import { readPDFBigEndianUint } from '../helpers.js'
import { parsePDFHexDigit } from '../parsers.js'

/**
 * Parses one embedded TrueType, OpenType, CFF, or Type 1 font program and extracts glyph outlines.
 *
 * @remarks
 * Recognizes the program from its leading bytes: an sfnt version tag (`0x00010000`, `true`, `OTTO`)
 * selects TrueType or OpenType, a PFB segment marker or `%!` selects Type 1, and anything else is read
 * as a bare CFF table. Throws `UNSUPPORTED` when no parser accepts the bytes.
 *
 * @example
 * ```ts
 * const program = new PDFFontProgram(fontFileBytes)
 * program.outline(font, 65).length > 0 // true for a glyph with contours
 * ```
 */
export class PDFFontProgram implements PDFFontProgramInterface {
	readonly #trueType: PDFTrueTypeFontData | undefined
	readonly #cff: PDFCFFFontData | undefined
	readonly #type1: PDFType1FontData | undefined
	readonly #glyphNames: ReadonlyMap<number, string>
	readonly #standardNames: ReadonlyMap<number, string> = new Map(PDF_STANDARD_ENCODING_NAMES)

	/**
	 * Creates a font program over decoded `/FontFile`, `/FontFile2`, or `/FontFile3` bytes.
	 *
	 * @param bytes - Decoded font program bytes
	 * @throws {@link PDFError} With `UNSUPPORTED` when no font parser accepts the bytes
	 */
	constructor(bytes: Uint8Array) {
		this.#glyphNames = new Map(PDF_GLYPH_NAME_UNICODE.map(([name, code]) => [code, name] as const))
		const tag = decodeLatin1(bytes.subarray(0, 4))
		const sfnt = tag === '\u0000\u0001\u0000\u0000' || tag === 'true' || tag === 'OTTO'
		const type1 = bytes[0] === 0x80 || tag.startsWith('%!')
		this.#trueType = sfnt ? this.#parseTrueTypeFont(bytes) : undefined
		this.#cff = this.#trueType?.cff ?? (sfnt || type1 ? undefined : this.#parseCFFFont(bytes))
		this.#type1 = type1 ? this.#parseType1Font(bytes) : undefined
		if (this.#trueType === undefined && this.#cff === undefined && this.#type1 === undefined) {
			throw new PDFError(`The ${bytes.length}-byte font program matches no supported format.`, {
				code: 'UNSUPPORTED',
				context: { length: bytes.length },
			})
		}
	}

	/** Holds the Type 1 built-in encoding mapping byte codes to glyph names, when the program carries one. */
	get encoding(): ReadonlyMap<number, string> | undefined {
		return this.#type1?.encoding
	}

	/**
	 * Extracts the outline of one character code in normalized 1-em glyph space.
	 *
	 * @param font - Resolved font whose encoding and CID maps select the glyph
	 * @param code - Character byte or 2-byte CID
	 * @returns Outline segments, or an empty outline when the glyph is absent
	 */
	outline(font: PDFResolvedFont, code: number): PDFOutline {
		const cff = this.#cff
		if (cff !== undefined)
			return this.#extractCFFOutline(cff, this.#resolveCFFGlyphId(font, cff, code))
		const trueType = this.#trueType
		if (trueType !== undefined) {
			if (font.composite)
				return this.#extractTrueTypeOutline(trueType, this.#resolveCIDGlyphId(font, code))
			const mappedUnicode = font.toUnicode?.get(code)
			const uni =
				font.codeToUnicode.get(code) ??
				(mappedUnicode !== undefined && mappedUnicode.length > 0
					? mappedUnicode.codePointAt(0)
					: undefined) ??
				code
			const gid =
				trueType.unicodeToGid.get(uni) ??
				trueType.codeToGid.get(code) ??
				trueType.unicodeToGid.get(code) ??
				code
			return this.#extractTrueTypeOutline(trueType, gid)
		}
		const type1 = this.#type1
		if (type1 === undefined) return []
		const name =
			font.codeToName.get(code) ??
			type1.encoding.get(code) ??
			this.#glyphNames.get(font.codeToUnicode.get(code) ?? code) ??
			this.#standardNames.get(code) ??
			'.notdef'
		return this.#extractType1Outline(type1, name)
	}

	// Maps a 2-byte CID through `/CIDToGIDMap` to a glyph ID, or keeps the CID as an identity mapping.
	#resolveCIDGlyphId(font: PDFResolvedFont, code: number): number {
		return font.cidToGid !== undefined
			? ((font.cidToGid[code * 2] ?? 0) << 8) | (font.cidToGid[code * 2 + 1] ?? 0)
			: code
	}

	// Executes a single CFF Type 2 charstring byte slice, recursively invoking subroutines up to depth 16.
	#execType2Slice(
		font: PDFCFFFontData,
		localSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>,
		bytes: Uint8Array,
		stack: number[],
		segments: PDFOutlineSegment[],
		state: { x: number; y: number; open: boolean; hasWidth: boolean; nStems: number },
		depth: number,
	): boolean {
		if (depth > 16) return true
		let pos = 0
		for (let step = 0; step < bytes.length * 2 && pos < bytes.length; step += 1) {
			const b0 = bytes[pos] ?? 0
			if (b0 >= 32 && b0 <= 246) {
				stack.push(b0 - 139)
				pos += 1
			} else if (b0 >= 247 && b0 <= 250 && pos + 1 < bytes.length) {
				stack.push((b0 - 247) * 256 + (bytes[pos + 1] ?? 0) + 108)
				pos += 2
			} else if (b0 >= 251 && b0 <= 254 && pos + 1 < bytes.length) {
				stack.push(-(b0 - 251) * 256 - (bytes[pos + 1] ?? 0) - 108)
				pos += 2
			} else if (b0 === 28 && pos + 2 < bytes.length) {
				const raw = ((bytes[pos + 1] ?? 0) << 8) | (bytes[pos + 2] ?? 0)
				stack.push(raw >= 0x8000 ? raw - 0x10000 : raw)
				pos += 3
			} else if (b0 === 255 && pos + 4 < bytes.length) {
				const raw =
					((bytes[pos + 1] ?? 0) << 24) |
					((bytes[pos + 2] ?? 0) << 16) |
					((bytes[pos + 3] ?? 0) << 8) |
					(bytes[pos + 4] ?? 0)
				stack.push((raw | 0) / 65_536)
				pos += 5
			} else if (b0 === 12 && pos + 1 < bytes.length) {
				const b1 = bytes[pos + 1] ?? 0
				pos += 2
				if (b1 === 12) {
					const b = stack.pop() ?? 1
					const a = stack.pop() ?? 0
					stack.push(b === 0 ? 0 : a / b)
				} else if (b1 === 9) {
					stack.push(Math.abs(stack.pop() ?? 0))
				} else if (b1 === 10) {
					const b = stack.pop() ?? 0
					stack.push((stack.pop() ?? 0) + b)
				} else if (b1 === 11) {
					const b = stack.pop() ?? 0
					stack.push((stack.pop() ?? 0) - b)
				} else if (b1 === 14) {
					stack.push(-(stack.pop() ?? 0))
				} else if (b1 === 24) {
					const b = stack.pop() ?? 0
					stack.push((stack.pop() ?? 0) * b)
				} else if (b1 === 26) {
					stack.push(Math.sqrt(Math.max(0, stack.pop() ?? 0)))
				} else if (b1 === 18) {
					stack.pop()
				} else if (b1 === 27) {
					stack.push(stack[stack.length - 1] ?? 0)
				} else if (b1 === 28) {
					const b = stack.pop() ?? 0
					const a = stack.pop() ?? 0
					stack.push(b, a)
				} else if (b1 === 34 && stack.length >= 7) {
					const vals = stack.splice(0, 7)
					const p1x = state.x + (vals[0] ?? 0)
					const p1y = state.y
					const p2x = p1x + (vals[1] ?? 0)
					const p2y = p1y + (vals[2] ?? 0)
					const p3x = p2x + (vals[3] ?? 0)
					const p3y = p2y
					const p4x = p3x + (vals[4] ?? 0)
					const p4y = p3y
					const p5x = p4x + (vals[5] ?? 0)
					const p5y = state.y
					const p6x = p5x + (vals[6] ?? 0)
					const p6y = state.y
					segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
					segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
					state.x = p6x
					state.y = p6y
					stack.length = 0
				} else if (b1 === 35 && stack.length >= 13) {
					const vals = stack.splice(0, 13)
					const p1x = state.x + (vals[0] ?? 0)
					const p1y = state.y + (vals[1] ?? 0)
					const p2x = p1x + (vals[2] ?? 0)
					const p2y = p1y + (vals[3] ?? 0)
					const p3x = p2x + (vals[4] ?? 0)
					const p3y = p2y + (vals[5] ?? 0)
					const p4x = p3x + (vals[6] ?? 0)
					const p4y = p3y + (vals[7] ?? 0)
					const p5x = p4x + (vals[8] ?? 0)
					const p5y = p4y + (vals[9] ?? 0)
					const p6x = p5x + (vals[10] ?? 0)
					const p6y = p5y + (vals[11] ?? 0)
					segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
					segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
					state.x = p6x
					state.y = p6y
					stack.length = 0
				} else if (b1 === 36 && stack.length >= 9) {
					const vals = stack.splice(0, 9)
					const p1x = state.x + (vals[0] ?? 0)
					const p1y = state.y + (vals[1] ?? 0)
					const p2x = p1x + (vals[2] ?? 0)
					const p2y = p1y + (vals[3] ?? 0)
					const p3x = p2x + (vals[4] ?? 0)
					const p3y = p2y
					const p4x = p3x + (vals[5] ?? 0)
					const p4y = p3y
					const p5x = p4x + (vals[6] ?? 0)
					const p5y = p4y + (vals[7] ?? 0)
					const p6x = p5x + (vals[8] ?? 0)
					const p6y = state.y
					segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
					segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
					state.x = p6x
					state.y = p6y
					stack.length = 0
				} else if (b1 === 37 && stack.length >= 11) {
					const vals = stack.splice(0, 11)
					const p1x = state.x + (vals[0] ?? 0)
					const p1y = state.y + (vals[1] ?? 0)
					const p2x = p1x + (vals[2] ?? 0)
					const p2y = p1y + (vals[3] ?? 0)
					const p3x = p2x + (vals[4] ?? 0)
					const p3y = p2y + (vals[5] ?? 0)
					const p4x = p3x + (vals[6] ?? 0)
					const p4y = p3y + (vals[7] ?? 0)
					const p5x = p4x + (vals[8] ?? 0)
					const p5y = p4y + (vals[9] ?? 0)
					const dxSum = p5x - state.x
					const dySum = p5y - state.y
					const p6x = Math.abs(dxSum) > Math.abs(dySum) ? p5x + (vals[10] ?? 0) : state.x
					const p6y = Math.abs(dxSum) > Math.abs(dySum) ? state.y : p5y + (vals[10] ?? 0)
					segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
					segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
					state.x = p6x
					state.y = p6y
					stack.length = 0
				} else {
					stack.length = 0
				}
			} else {
				pos += 1
				if (b0 === 10) {
					const idx = (stack.pop() ?? 0) + this.#computeCFFSubrBias(localSubrs.length)
					const sub = localSubrs[idx]
					if (
						sub !== undefined &&
						this.#execType2Slice(font, localSubrs, sub, stack, segments, state, depth + 1)
					) {
						return true
					}
				} else if (b0 === 29) {
					const idx = (stack.pop() ?? 0) + this.#computeCFFSubrBias(font.globalSubrs.length)
					const sub = font.globalSubrs[idx]
					if (
						sub !== undefined &&
						this.#execType2Slice(font, localSubrs, sub, stack, segments, state, depth + 1)
					) {
						return true
					}
				} else if (b0 === 11) {
					return false
				} else if (b0 === 14) {
					if (state.open) segments.push({ command: 'Z' })
					stack.length = 0
					return true
				} else if (b0 === 1 || b0 === 3 || b0 === 18 || b0 === 23) {
					if (!state.hasWidth && stack.length % 2 === 1) stack.shift()
					state.hasWidth = true
					state.nStems += stack.length >>> 1
					stack.length = 0
				} else if (b0 === 19 || b0 === 20) {
					if (!state.hasWidth && stack.length % 2 === 1) stack.shift()
					state.hasWidth = true
					state.nStems += stack.length >>> 1
					stack.length = 0
					pos += Math.ceil(state.nStems / 8)
				} else if (b0 === 21) {
					if (!state.hasWidth && stack.length > 2) stack.shift()
					state.hasWidth = true
					if (state.open) segments.push({ command: 'Z' })
					state.x += stack[0] ?? 0
					state.y += stack[1] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack.length = 0
				} else if (b0 === 22) {
					if (!state.hasWidth && stack.length > 1) stack.shift()
					state.hasWidth = true
					if (state.open) segments.push({ command: 'Z' })
					state.x += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack.length = 0
				} else if (b0 === 4) {
					if (!state.hasWidth && stack.length > 1) stack.shift()
					state.hasWidth = true
					if (state.open) segments.push({ command: 'Z' })
					state.y += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack.length = 0
				} else if (b0 === 5) {
					for (let i = 0; i + 1 < stack.length; i += 2) {
						state.x += stack[i] ?? 0
						state.y += stack[i + 1] ?? 0
						segments.push({ command: 'L', x: state.x, y: state.y })
					}
					stack.length = 0
				} else if (b0 === 6 || b0 === 7) {
					for (let i = 0; i < stack.length; i += 1) {
						const isHoriz = b0 === 6 ? i % 2 === 0 : i % 2 === 1
						if (isHoriz) state.x += stack[i] ?? 0
						else state.y += stack[i] ?? 0
						segments.push({ command: 'L', x: state.x, y: state.y })
					}
					stack.length = 0
				} else if (b0 === 8) {
					for (let i = 0; i + 5 < stack.length; i += 6) {
						const x1 = state.x + (stack[i] ?? 0)
						const y1 = state.y + (stack[i + 1] ?? 0)
						const x2 = x1 + (stack[i + 2] ?? 0)
						const y2 = y1 + (stack[i + 3] ?? 0)
						const x3 = x2 + (stack[i + 4] ?? 0)
						const y3 = y2 + (stack[i + 5] ?? 0)
						segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
						state.x = x3
						state.y = y3
					}
					stack.length = 0
				} else if (b0 === 24) {
					const curveEnd = Math.floor((stack.length - 2) / 6) * 6
					for (let i = 0; i < curveEnd; i += 6) {
						const x1 = state.x + (stack[i] ?? 0)
						const y1 = state.y + (stack[i + 1] ?? 0)
						const x2 = x1 + (stack[i + 2] ?? 0)
						const y2 = y1 + (stack[i + 3] ?? 0)
						const x3 = x2 + (stack[i + 4] ?? 0)
						const y3 = y2 + (stack[i + 5] ?? 0)
						segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
						state.x = x3
						state.y = y3
					}
					if (curveEnd + 1 < stack.length) {
						state.x += stack[curveEnd] ?? 0
						state.y += stack[curveEnd + 1] ?? 0
						segments.push({ command: 'L', x: state.x, y: state.y })
					}
					stack.length = 0
				} else if (b0 === 25) {
					const lineEnd = Math.floor((stack.length - 6) / 2) * 2
					for (let i = 0; i < lineEnd; i += 2) {
						state.x += stack[i] ?? 0
						state.y += stack[i + 1] ?? 0
						segments.push({ command: 'L', x: state.x, y: state.y })
					}
					if (lineEnd + 5 < stack.length) {
						const x1 = state.x + (stack[lineEnd] ?? 0)
						const y1 = state.y + (stack[lineEnd + 1] ?? 0)
						const x2 = x1 + (stack[lineEnd + 2] ?? 0)
						const y2 = y1 + (stack[lineEnd + 3] ?? 0)
						const x3 = x2 + (stack[lineEnd + 4] ?? 0)
						const y3 = y2 + (stack[lineEnd + 5] ?? 0)
						segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
						state.x = x3
						state.y = y3
					}
					stack.length = 0
				} else if (b0 === 26 || b0 === 27) {
					const hasStartDx = stack.length % 4 === 1
					const startOffset = hasStartDx ? 1 : 0
					for (let i = startOffset; i + 3 < stack.length; i += 4) {
						const lead = i === startOffset && hasStartDx ? (stack[0] ?? 0) : 0
						const x1 = state.x + (b0 === 26 ? lead : (stack[i] ?? 0))
						const y1 = state.y + (b0 === 26 ? (stack[i] ?? 0) : lead)
						const x2 = x1 + (stack[i + 1] ?? 0)
						const y2 = y1 + (stack[i + 2] ?? 0)
						const x3 = x2 + (b0 === 26 ? 0 : (stack[i + 3] ?? 0))
						const y3 = y2 + (b0 === 26 ? (stack[i + 3] ?? 0) : 0)
						segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
						state.x = x3
						state.y = y3
					}
					stack.length = 0
				} else if (b0 === 30 || b0 === 31) {
					const startHoriz = b0 === 31
					for (let stepIdx = 0; stepIdx * 4 + 3 < stack.length; stepIdx += 1) {
						const i = stepIdx * 4
						const horiz = stepIdx % 2 === 0 ? startHoriz : !startHoriz
						const isLast = i + 5 === stack.length
						const lastExtra = isLast ? (stack[i + 4] ?? 0) : 0
						const x1 = state.x + (horiz ? (stack[i] ?? 0) : 0)
						const y1 = state.y + (horiz ? 0 : (stack[i] ?? 0))
						const x2 = x1 + (stack[i + 1] ?? 0)
						const y2 = y1 + (stack[i + 2] ?? 0)
						const x3 = x2 + (horiz ? lastExtra : (stack[i + 3] ?? 0))
						const y3 = y2 + (horiz ? (stack[i + 3] ?? 0) : lastExtra)
						segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
						state.x = x3
						state.y = y3
						if (isLast) break
					}
					stack.length = 0
				} else {
					stack.length = 0
				}
			}
		}
		return false
	}

	// Executes a CFF Type 2 charstring program into normalized font-space outline segments.
	#extractCFFOutline(font: PDFCFFFontData, gid: number): PDFOutline {
		const charBytes = font.charStrings[gid]
		if (charBytes === undefined) return []
		const fdIdx = font.fdSelect?.get(gid)
		const localSubrs =
			fdIdx !== undefined
				? (font.fdPrivates[fdIdx]?.localSubrs ?? font.localSubrs)
				: font.localSubrs
		const stack: number[] = []
		const segments: PDFOutlineSegment[] = []
		const state = { x: 0, y: 0, open: false, hasWidth: false, nStems: 0 }
		this.#execType2Slice(font, localSubrs, charBytes, stack, segments, state, 0)
		const [a, b, c, d, e, f] = font.fontMatrix
		return segments.map((seg) => {
			if (seg.command === 'Z') return seg
			if (seg.command === 'M' || seg.command === 'L') {
				return { command: seg.command, x: a * seg.x + c * seg.y + e, y: b * seg.x + d * seg.y + f }
			}
			if (seg.command === 'C') {
				return {
					command: 'C',
					x1: a * seg.x1 + c * seg.y1 + e,
					y1: b * seg.x1 + d * seg.y1 + f,
					x2: a * seg.x2 + c * seg.y2 + e,
					y2: b * seg.x2 + d * seg.y2 + f,
					x: a * seg.x + c * seg.y + e,
					y: b * seg.x + d * seg.y + f,
				}
			}
			return seg
		})
	}

	// Executes a Type 1 charstring byte slice into outline segments.
	#execType1Slice(
		font: PDFType1FontData,
		bytes: Uint8Array,
		stack: number[],
		psStack: number[],
		segments: PDFOutlineSegment[],
		state: { x: number; y: number; open: boolean },
		depth: number,
	): boolean {
		if (depth > 16) return true
		let pos = 0
		for (let step = 0; step < bytes.length * 2 && pos < bytes.length; step += 1) {
			const b0 = bytes[pos] ?? 0
			if (b0 >= 32 && b0 <= 246) {
				stack.push(b0 - 139)
				pos += 1
			} else if (b0 >= 247 && b0 <= 250 && pos + 1 < bytes.length) {
				stack.push((b0 - 247) * 256 + (bytes[pos + 1] ?? 0) + 108)
				pos += 2
			} else if (b0 >= 251 && b0 <= 254 && pos + 1 < bytes.length) {
				stack.push(-(b0 - 251) * 256 - (bytes[pos + 1] ?? 0) - 108)
				pos += 2
			} else if (b0 === 255 && pos + 4 < bytes.length) {
				const raw =
					((bytes[pos + 1] ?? 0) << 24) |
					((bytes[pos + 2] ?? 0) << 16) |
					((bytes[pos + 3] ?? 0) << 8) |
					(bytes[pos + 4] ?? 0)
				stack.push(raw | 0)
				pos += 5
			} else if (b0 === 12 && pos + 1 < bytes.length) {
				const b1 = bytes[pos + 1] ?? 0
				pos += 2
				if (b1 === 7) {
					state.x = stack[0] ?? 0
					state.y = stack[1] ?? 0
					stack.length = 0
				} else if (b1 === 12) {
					const num2 = stack.pop() ?? 1
					const num1 = stack.pop() ?? 0
					stack.push(num2 === 0 ? 0 : num1 / num2)
				} else if (b1 === 16) {
					const otherSubr = stack.pop() ?? 0
					const nArgs = stack.pop() ?? 0
					const args = stack.splice(Math.max(0, stack.length - nArgs), nArgs)
					if (otherSubr === 0 && args.length >= 3) {
						psStack.push(args[0] ?? 0, args[1] ?? 0)
					} else {
						for (let k = args.length - 1; k >= 0; k -= 1) psStack.push(args[k] ?? 0)
					}
				} else if (b1 === 17) {
					stack.push(psStack.pop() ?? 0)
				} else {
					stack.length = 0
				}
			} else {
				pos += 1
				if (b0 === 10) {
					const idx = stack.pop() ?? 0
					const sub = font.subrs[idx]
					if (
						sub !== undefined &&
						this.#execType1Slice(font, sub, stack, psStack, segments, state, depth + 1)
					) {
						return true
					}
				} else if (b0 === 11) {
					return false
				} else if (b0 === 14) {
					if (state.open) segments.push({ command: 'Z' })
					stack.length = 0
					return true
				} else if (b0 === 9) {
					if (state.open) {
						segments.push({ command: 'Z' })
						state.open = false
					}
					stack.length = 0
				} else if (b0 === 13) {
					state.x = stack[0] ?? 0
					state.y = 0
					stack.length = 0
				} else if (b0 === 21) {
					state.x += stack[0] ?? 0
					state.y += stack[1] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack.length = 0
				} else if (b0 === 22) {
					state.x += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack.length = 0
				} else if (b0 === 4) {
					state.y += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack.length = 0
				} else if (b0 === 5) {
					state.x += stack[0] ?? 0
					state.y += stack[1] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
					stack.length = 0
				} else if (b0 === 6) {
					state.x += stack[0] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
					stack.length = 0
				} else if (b0 === 7) {
					state.y += stack[0] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
					stack.length = 0
				} else if (b0 === 8) {
					const x1 = state.x + (stack[0] ?? 0)
					const y1 = state.y + (stack[1] ?? 0)
					const x2 = x1 + (stack[2] ?? 0)
					const y2 = y1 + (stack[3] ?? 0)
					const x3 = x2 + (stack[4] ?? 0)
					const y3 = y2 + (stack[5] ?? 0)
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
					stack.length = 0
				} else if (b0 === 30) {
					const x1 = state.x
					const y1 = state.y + (stack[0] ?? 0)
					const x2 = x1 + (stack[1] ?? 0)
					const y2 = y1 + (stack[2] ?? 0)
					const x3 = x2 + (stack[3] ?? 0)
					const y3 = y2
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
					stack.length = 0
				} else if (b0 === 31) {
					const x1 = state.x + (stack[0] ?? 0)
					const y1 = state.y
					const x2 = x1 + (stack[1] ?? 0)
					const y2 = y1 + (stack[2] ?? 0)
					const x3 = x2
					const y3 = y2 + (stack[3] ?? 0)
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
					stack.length = 0
				} else {
					stack.length = 0
				}
			}
		}
		return false
	}

	// Extracts normalized font-space vector outline segments for a Type 1 glyph by name.
	#extractType1Outline(font: PDFType1FontData, glyphName: string): PDFOutline {
		const bytes = font.charStrings.get(glyphName)
		if (bytes === undefined) return []
		const stack: number[] = []
		const psStack: number[] = []
		const segments: PDFOutlineSegment[] = []
		const state = { x: 0, y: 0, open: false }
		this.#execType1Slice(font, bytes, stack, psStack, segments, state, 0)
		const [a, b, c, d, e, f] = font.fontMatrix
		return segments.map((seg) => {
			if (seg.command === 'Z') return seg
			if (seg.command === 'M' || seg.command === 'L') {
				return { command: seg.command, x: a * seg.x + c * seg.y + e, y: b * seg.x + d * seg.y + f }
			}
			if (seg.command === 'C') {
				return {
					command: 'C',
					x1: a * seg.x1 + c * seg.y1 + e,
					y1: b * seg.x1 + d * seg.y1 + f,
					x2: a * seg.x2 + c * seg.y2 + e,
					y2: b * seg.x2 + d * seg.y2 + f,
					x: a * seg.x + c * seg.y + e,
					y: b * seg.x + d * seg.y + f,
				}
			}
			return seg
		})
	}

	// Resolves a character or CID code to its glyph ID inside a CFF font program.
	#resolveCFFGlyphId(font: PDFResolvedFont, cff: PDFCFFFontData, code: number): number {
		if (font.composite) return this.#resolveCIDGlyphId(font, code)
		const name =
			font.codeToName.get(code) ?? this.#glyphNames.get(font.codeToUnicode.get(code) ?? code)
		if (name !== undefined && cff.nameToGid.has(name)) {
			return cff.nameToGid.get(name) ?? 0
		}
		return cff.codeToGid.get(code) ?? code
	}

	// Reads delta-encoded TrueType `glyf` X or Y coordinates into normalized 1-em units.
	#readTrueTypeCoords(
		sfnt: Uint8Array,
		dv: DataView,
		flags: readonly number[],
		startPos: number,
		shortMask: number,
		sameMask: number,
		invEm: number,
	): readonly [coords: Float64Array, nextOffset: number] {
		const numPts = flags.length
		const coords = new Float64Array(numPts)
		let pos = startPos
		let acc = 0
		for (let i = 0; i < numPts && pos <= sfnt.length; i += 1) {
			const fl = flags[i] ?? 0
			if ((fl & shortMask) !== 0) {
				const delta = sfnt[pos] ?? 0
				pos += 1
				acc += (fl & sameMask) !== 0 ? delta : -delta
			} else if ((fl & sameMask) === 0 && pos + 2 <= sfnt.length) {
				acc += dv.getInt16(pos, false)
				pos += 2
			}
			coords[i] = acc * invEm
		}
		return [coords, pos]
	}

	// Extracts vector outline segments in 1-em normalized coordinates for a TrueType glyph `gid`.
	#extractTrueTypeOutline(font: PDFTrueTypeFontData, gid: number, depth = 0): PDFOutline {
		if (depth > 8 || font.glyfOffset === 0 || font.locaOffset === 0 || gid < 0) return []
		if (font.numGlyphs > 0 && gid >= font.numGlyphs) return []
		const sfnt = font.sfnt
		const dv = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength)
		const locaEntryBytes = font.indexToLocFormat === 0 ? 2 : 4
		if (font.locaOffset + (gid + 2) * locaEntryBytes > sfnt.length) return []
		const gOff =
			font.indexToLocFormat === 0
				? dv.getUint16(font.locaOffset + gid * 2, false) * 2
				: dv.getUint32(font.locaOffset + gid * 4, false)
		const gNext =
			font.indexToLocFormat === 0
				? dv.getUint16(font.locaOffset + (gid + 1) * 2, false) * 2
				: dv.getUint32(font.locaOffset + (gid + 1) * 4, false)
		if (gNext <= gOff || font.glyfOffset + gOff + 10 > sfnt.length) return []

		const start = font.glyfOffset + gOff
		const numContours = dv.getInt16(start, false)
		const invEm = 1 / font.unitsPerEm
		if (numContours < 0) {
			const out: PDFOutlineSegment[] = []
			let pos = start + 10
			for (let comp = 0; comp < 64 && pos + 4 <= sfnt.length; comp += 1) {
				const flags = dv.getUint16(pos, false)
				const compGid = dv.getUint16(pos + 2, false)
				pos += 4
				const dxRaw =
					(flags & 1) !== 0
						? (flags & 2) !== 0
							? dv.getInt16(pos, false)
							: dv.getUint16(pos, false)
						: (flags & 2) !== 0
							? dv.getInt8(pos)
							: dv.getUint8(pos)
				const dyRaw =
					(flags & 1) !== 0
						? (flags & 2) !== 0
							? dv.getInt16(pos + 2, false)
							: dv.getUint16(pos + 2, false)
						: (flags & 2) !== 0
							? dv.getInt8(pos + 1)
							: dv.getUint8(pos + 1)
				pos += (flags & 1) !== 0 ? 4 : 2
				const tx = (flags & 2) !== 0 ? dxRaw * invEm : 0
				const ty = (flags & 2) !== 0 ? dyRaw * invEm : 0
				const a =
					(flags & 8) !== 0
						? dv.getInt16(pos, false) / 16384
						: (flags & 64) !== 0 || (flags & 128) !== 0
							? dv.getInt16(pos, false) / 16384
							: 1
				const b = (flags & 128) !== 0 ? dv.getInt16(pos + 2, false) / 16384 : 0
				const c = (flags & 128) !== 0 ? dv.getInt16(pos + 4, false) / 16384 : 0
				const d =
					(flags & 8) !== 0
						? a
						: (flags & 64) !== 0
							? dv.getInt16(pos + 2, false) / 16384
							: (flags & 128) !== 0
								? dv.getInt16(pos + 6, false) / 16384
								: 1
				pos += (flags & 8) !== 0 ? 2 : (flags & 64) !== 0 ? 4 : (flags & 128) !== 0 ? 8 : 0
				const sub = this.#extractTrueTypeOutline(font, compGid, depth + 1)
				for (const seg of sub) {
					if (seg.command === 'Z') {
						out.push(seg)
					} else if (seg.command === 'M' || seg.command === 'L') {
						out.push({
							command: seg.command,
							x: a * seg.x + c * seg.y + tx,
							y: b * seg.x + d * seg.y + ty,
						})
					} else if (seg.command === 'Q') {
						out.push({
							command: 'Q',
							x1: a * seg.x1 + c * seg.y1 + tx,
							y1: b * seg.x1 + d * seg.y1 + ty,
							x: a * seg.x + c * seg.y + tx,
							y: b * seg.x + d * seg.y + ty,
						})
					}
				}
				if ((flags & 32) === 0) break
			}
			return out
		}
		if (numContours === 0 || start + 12 + numContours * 2 > sfnt.length) return []
		const endPts: number[] = []
		for (let i = 0; i < numContours; i += 1) {
			endPts.push(dv.getUint16(start + 10 + i * 2, false))
		}
		const numPts = (endPts[numContours - 1] ?? 0) + 1
		const insLen = dv.getUint16(start + 10 + numContours * 2, false)
		const flagsStart = start + 12 + numContours * 2 + insLen
		const flags: number[] = []
		let flagsPos = flagsStart
		for (
			let step = 0;
			step < numPts && flags.length < numPts && flagsPos < sfnt.length;
			step += 1
		) {
			const fl = sfnt[flagsPos] ?? 0
			flagsPos += 1
			flags.push(fl)
			if ((fl & 8) !== 0 && flagsPos < sfnt.length) {
				const rep = sfnt[flagsPos] ?? 0
				flagsPos += 1
				for (let r = 0; r < rep && flags.length < numPts; r += 1) flags.push(fl)
			}
		}
		if (flags.length < numPts) return []
		const [xs, ysPos] = this.#readTrueTypeCoords(sfnt, dv, flags, flagsPos, 2, 16, invEm)
		const [ys] = this.#readTrueTypeCoords(sfnt, dv, flags, ysPos, 4, 32, invEm)
		const out: PDFOutlineSegment[] = []
		let first = 0
		for (let contourIdx = 0; contourIdx < endPts.length; contourIdx += 1) {
			const last = endPts[contourIdx] ?? 0
			const count = last - first + 1
			if (count >= 2) {
				const p0x = xs[first] ?? 0
				const p0y = ys[first] ?? 0
				const p0On = ((flags[first] ?? 0) & 1) !== 0
				const pLastX = xs[last] ?? 0
				const pLastY = ys[last] ?? 0
				const pLastOn = ((flags[last] ?? 0) & 1) !== 0
				const startX = p0On ? p0x : pLastOn ? pLastX : (p0x + pLastX) * 0.5
				const startY = p0On ? p0y : pLastOn ? pLastY : (p0y + pLastY) * 0.5
				out.push({ command: 'M', x: startX, y: startY })
				let idx = p0On ? 1 : 0
				for (let step = 0; step <= count && idx < count; step += 1) {
					const cur = first + idx
					const curOn = ((flags[cur] ?? 0) & 1) !== 0
					const curX = xs[cur] ?? 0
					const curY = ys[cur] ?? 0
					if (curOn) {
						out.push({ command: 'L', x: curX, y: curY })
						idx += 1
					} else {
						const nextIdx = (idx + 1) % count
						const next = first + nextIdx
						const nextOn = ((flags[next] ?? 0) & 1) !== 0
						const nextX = xs[next] ?? 0
						const nextY = ys[next] ?? 0
						if (nextOn) {
							out.push({ command: 'Q', x1: curX, y1: curY, x: nextX, y: nextY })
							idx += 2
						} else {
							out.push({
								command: 'Q',
								x1: curX,
								y1: curY,
								x: (curX + nextX) * 0.5,
								y: (curY + nextY) * 0.5,
							})
							idx += 1
						}
					}
				}
				if (idx === count && !p0On) {
					// Already closed onto startX/startY if last point was off-curve
				} else if (idx <= count && p0On) {
					out.push({ command: 'L', x: startX, y: startY })
				}
				out.push({ command: 'Z' })
			}
			first = last + 1
		}
		return out
	}

	// Computes the CFF Type 2 subroutine bias for `count` subroutine entries.
	#computeCFFSubrBias(count: number): number {
		return count < 1240 ? 107 : count < 33_900 ? 1131 : 32_768
	}

	// Parses a CFF `INDEX` structure starting at `offset` into slices and the next byte offset.
	#parseCFFIndex(
		bytes: Uint8Array,
		offset: number,
	): readonly [items: ReadonlyArray<Uint8Array<ArrayBuffer>>, nextOffset: number] | undefined {
		if (offset + 2 > bytes.length) return undefined
		const count = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
		if (count === 0) return [[], offset + 2]
		if (offset + 3 > bytes.length) return undefined
		const offSize = bytes[offset + 2] ?? 0
		if (offSize < 1 || offSize > 4) return undefined
		const tableStart = offset + 3
		const dataStart = tableStart + (count + 1) * offSize - 1
		if (tableStart + (count + 1) * offSize > bytes.length) return undefined
		const offsets: number[] = []
		for (let index = 0; index <= count; index += 1) {
			offsets.push(readPDFBigEndianUint(bytes, tableStart + index * offSize, offSize))
		}
		const items: Array<Uint8Array<ArrayBuffer>> = []
		for (let index = 0; index < count; index += 1) {
			const start = dataStart + (offsets[index] ?? 1)
			const end = dataStart + (offsets[index + 1] ?? 1)
			if (end < start || end > bytes.length) return undefined
			items.push(new Uint8Array(bytes.subarray(start, end)))
		}
		const lastOff = offsets[count] ?? 1
		return [items, dataStart + lastOff]
	}

	// Parses a CFF DICT byte slice into operator-keyed numeric operand arrays.
	#parseCFFDict(bytes: Uint8Array): ReadonlyMap<number, readonly number[]> {
		const dict = new Map<number, readonly number[]>()
		const stack: number[] = []
		let cursor = 0
		for (let step = 0; step < bytes.length; step += 1) {
			if (cursor >= bytes.length) break
			const b0 = bytes[cursor] ?? 0
			if (b0 <= 21) {
				if (b0 === 12 && cursor + 1 < bytes.length) {
					const b1 = bytes[cursor + 1] ?? 0
					dict.set((12 << 8) | b1, [...stack])
					cursor += 2
				} else {
					dict.set(b0, [...stack])
					cursor += 1
				}
				stack.length = 0
			} else if (b0 === 28 && cursor + 2 < bytes.length) {
				const raw = ((bytes[cursor + 1] ?? 0) << 8) | (bytes[cursor + 2] ?? 0)
				stack.push(raw >= 0x8000 ? raw - 0x10000 : raw)
				cursor += 3
			} else if (b0 === 29 && cursor + 4 < bytes.length) {
				const raw =
					((bytes[cursor + 1] ?? 0) << 24) |
					((bytes[cursor + 2] ?? 0) << 16) |
					((bytes[cursor + 3] ?? 0) << 8) |
					(bytes[cursor + 4] ?? 0)
				stack.push(raw | 0)
				cursor += 5
			} else if (b0 === 30) {
				// BCD real number terminated by 0xf nibble
				const chars: string[] = []
				let pos = cursor + 1
				let done = false
				const nibs = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-', '']
				for (let j = 0; j < 64 && pos < bytes.length && !done; j += 1) {
					const byte = bytes[pos] ?? 0xff
					pos += 1
					const hi = byte >>> 4
					const lo = byte & 0x0f
					if (hi === 0x0f) {
						done = true
					} else {
						chars.push(nibs[hi] ?? '')
						if (lo === 0x0f) done = true
						else chars.push(nibs[lo] ?? '')
					}
				}
				stack.push(Number(chars.join('')) || 0)
				cursor = pos
			} else if (b0 >= 32 && b0 <= 246) {
				stack.push(b0 - 139)
				cursor += 1
			} else if (b0 >= 247 && b0 <= 250 && cursor + 1 < bytes.length) {
				stack.push((b0 - 247) * 256 + (bytes[cursor + 1] ?? 0) + 108)
				cursor += 2
			} else if (b0 >= 251 && b0 <= 254 && cursor + 1 < bytes.length) {
				stack.push(-(b0 - 251) * 256 - (bytes[cursor + 1] ?? 0) - 108)
				cursor += 2
			} else {
				cursor += 1
			}
		}
		return dict
	}

	// Parses a CFF SID to its glyph name using standard strings plus custom String INDEX entries.
	#parseCFFString(sid: number, strings: readonly string[]): string {
		if (sid < PDF_CFF_STANDARD_STRINGS.length) return PDF_CFF_STANDARD_STRINGS[sid] ?? '.notdef'
		return strings[sid - PDF_CFF_STANDARD_STRINGS.length] ?? '.notdef'
	}

	// Parses a Compact Font Format (CFF) font table into charstrings, subroutines, and encodings.
	#parseCFFFont(cff: Uint8Array): PDFCFFFontData | undefined {
		if (cff.length < 4) return undefined
		const hdrSize = cff[2] ?? 4
		const nameIdx = this.#parseCFFIndex(cff, hdrSize)
		if (nameIdx === undefined) return undefined
		const topIdx = this.#parseCFFIndex(cff, nameIdx[1])
		if (topIdx === undefined || topIdx[0].length === 0) return undefined
		const strIdx = this.#parseCFFIndex(cff, topIdx[1])
		if (strIdx === undefined) return undefined
		const gsubrIdx = this.#parseCFFIndex(cff, strIdx[1])
		if (gsubrIdx === undefined) return undefined
		const customStrings = strIdx[0].map((slice) => decodeLatin1(slice))
		const topDict = this.#parseCFFDict(topIdx[0][0] ?? new Uint8Array(0))
		const charStringsOff = topDict.get(17)?.[0]
		if (charStringsOff === undefined || charStringsOff <= 0) return undefined
		const charIdx = this.#parseCFFIndex(cff, charStringsOff)
		if (charIdx === undefined) return undefined
		const charStrings = charIdx[0]
		const glyphCount = charStrings.length
		const matrixVals = topDict.get((12 << 8) | 7)
		const fontMatrix: PDFMatrix =
			matrixVals !== undefined && matrixVals.length >= 6
				? [
						matrixVals[0] ?? 0.001,
						matrixVals[1] ?? 0,
						matrixVals[2] ?? 0,
						matrixVals[3] ?? 0.001,
						matrixVals[4] ?? 0,
						matrixVals[5] ?? 0,
					]
				: [0.001, 0, 0, 0.001, 0, 0]

		const privEntry = topDict.get(18)
		const privSize = privEntry?.[0] ?? 0
		const privOff = privEntry?.[1] ?? 0
		const privDict =
			privSize > 0 && privOff > 0 && privOff + privSize <= cff.length
				? this.#parseCFFDict(cff.subarray(privOff, privOff + privSize))
				: new Map<number, readonly number[]>()
		const subrRel = privDict.get(19)?.[0] ?? 0
		const localSubrs =
			subrRel > 0 && privOff + subrRel < cff.length
				? (this.#parseCFFIndex(cff, privOff + subrRel)?.[0] ?? [])
				: []
		const defaultWidthX = privDict.get(20)?.[0] ?? 0
		const nominalWidthX = privDict.get(21)?.[0] ?? 0

		// Parse Charset for name -> GID
		const nameToGid = new Map<string, number>([['.notdef', 0]])
		const charsetOff = topDict.get(15)?.[0] ?? 0
		if (charsetOff > 2 && charsetOff < cff.length) {
			const fmt = cff[charsetOff] ?? 0
			if (fmt === 0) {
				for (
					let gid = 1;
					gid < glyphCount && charsetOff + 1 + (gid - 1) * 2 + 2 <= cff.length;
					gid += 1
				) {
					const sid =
						((cff[charsetOff + 1 + (gid - 1) * 2] ?? 0) << 8) |
						(cff[charsetOff + 2 + (gid - 1) * 2] ?? 0)
					nameToGid.set(this.#parseCFFString(sid, customStrings), gid)
				}
			} else if (fmt === 1 || fmt === 2) {
				const entrySize = fmt === 1 ? 3 : 4
				let pos = charsetOff + 1
				let gid = 1
				for (
					let step = 0;
					step < glyphCount && gid < glyphCount && pos + entrySize <= cff.length;
					step += 1
				) {
					const firstSid = ((cff[pos] ?? 0) << 8) | (cff[pos + 1] ?? 0)
					const nLeft =
						fmt === 1 ? (cff[pos + 2] ?? 0) : ((cff[pos + 2] ?? 0) << 8) | (cff[pos + 3] ?? 0)
					pos += entrySize
					for (let k = 0; k <= nLeft && gid < glyphCount; k += 1) {
						nameToGid.set(this.#parseCFFString(firstSid + k, customStrings), gid)
						gid += 1
					}
				}
			}
		}

		// Parse CFF internal Encoding
		const codeToGid = new Map<number, number>()
		const encOff = topDict.get(16)?.[0] ?? 0
		if (encOff > 1 && encOff < cff.length) {
			const fmt = (cff[encOff] ?? 0) & 0x7f
			if (fmt === 0) {
				const nCodes = cff[encOff + 1] ?? 0
				for (let i = 0; i < nCodes && encOff + 2 + i < cff.length; i += 1) {
					codeToGid.set(cff[encOff + 2 + i] ?? 0, i + 1)
				}
			} else if (fmt === 1) {
				const nRanges = cff[encOff + 1] ?? 0
				let gid = 1
				for (let r = 0; r < nRanges && encOff + 2 + r * 2 + 2 <= cff.length; r += 1) {
					const first = cff[encOff + 2 + r * 2] ?? 0
					const nLeft = cff[encOff + 3 + r * 2] ?? 0
					for (let k = 0; k <= nLeft; k += 1) {
						codeToGid.set(first + k, gid)
						gid += 1
					}
				}
			}
		}

		// CID-keyed FDArray & FDSelect
		const fdPrivates: Array<{
			readonly localSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>
			readonly defaultWidthX: number
			readonly nominalWidthX: number
		}> = []
		const fdArrayOff = topDict.get((12 << 8) | 36)?.[0]
		if (fdArrayOff !== undefined && fdArrayOff > 0) {
			const fdIdx = this.#parseCFFIndex(cff, fdArrayOff)
			if (fdIdx !== undefined) {
				for (const fdBytes of fdIdx[0]) {
					const fdDict = this.#parseCFFDict(fdBytes)
					const fPriv = fdDict.get(18)
					const fSize = fPriv?.[0] ?? 0
					const fOff = fPriv?.[1] ?? 0
					const fpDict =
						fSize > 0 && fOff > 0 && fOff + fSize <= cff.length
							? this.#parseCFFDict(cff.subarray(fOff, fOff + fSize))
							: new Map<number, readonly number[]>()
					const fSubrRel = fpDict.get(19)?.[0] ?? 0
					const fSubrs =
						fSubrRel > 0 && fOff + fSubrRel < cff.length
							? (this.#parseCFFIndex(cff, fOff + fSubrRel)?.[0] ?? [])
							: []
					fdPrivates.push({
						localSubrs: fSubrs,
						defaultWidthX: fpDict.get(20)?.[0] ?? 0,
						nominalWidthX: fpDict.get(21)?.[0] ?? 0,
					})
				}
			}
		}
		const fdSelectMap = new Map<number, number>()
		const fdSelectOff = topDict.get((12 << 8) | 37)?.[0]
		if (fdSelectOff !== undefined && fdSelectOff > 0 && fdSelectOff < cff.length) {
			const fmt = cff[fdSelectOff] ?? 0
			if (fmt === 0) {
				for (let gid = 0; gid < glyphCount && fdSelectOff + 1 + gid < cff.length; gid += 1) {
					fdSelectMap.set(gid, cff[fdSelectOff + 1 + gid] ?? 0)
				}
			} else if (fmt === 3 && fdSelectOff + 3 <= cff.length) {
				const nRanges = ((cff[fdSelectOff + 1] ?? 0) << 8) | (cff[fdSelectOff + 2] ?? 0)
				for (let r = 0; r < nRanges && fdSelectOff + 3 + r * 3 + 5 <= cff.length; r += 1) {
					const base = fdSelectOff + 3 + r * 3
					const firstGid = ((cff[base] ?? 0) << 8) | (cff[base + 1] ?? 0)
					const fd = cff[base + 2] ?? 0
					const nextGid = ((cff[base + 3] ?? 0) << 8) | (cff[base + 4] ?? 0)
					for (let gid = firstGid; gid < nextGid; gid += 1) {
						fdSelectMap.set(gid, fd)
					}
				}
			}
		}

		return {
			cff: new Uint8Array(cff),
			glyphCount,
			charStrings,
			globalSubrs: gsubrIdx[0],
			localSubrs,
			defaultWidthX,
			nominalWidthX,
			fontMatrix,
			nameToGid,
			codeToGid,
			fdPrivates,
			...(fdSelectMap.size > 0 ? { fdSelect: fdSelectMap } : {}),
		}
	}

	// Decrypts PostScript Type 1 `eexec` or charstring cipher bytes using the standard R=55665/4330 key.
	#parseType1Cipher(
		bytes: Uint8Array,
		initialKey: number,
		skipBytes: number,
	): Uint8Array<ArrayBuffer> {
		if (bytes.length <= skipBytes) return new Uint8Array(0)
		const out = new Uint8Array(bytes.length - skipBytes)
		let key = initialKey
		for (let index = 0; index < bytes.length; index += 1) {
			const cipher = bytes[index] ?? 0
			const plain = cipher ^ (key >>> 8)
			key = ((cipher + key) * 52845 + 22719) & 0xffff
			if (index >= skipBytes) out[index - skipBytes] = plain
		}
		return out
	}

	// Parses hexadecimal digits from `bytes` (skipping whitespace) into raw decoded bytes.
	#parseHexBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
		const digits = Array.from(bytes, (byte) => parsePDFHexDigit(byte)).filter(
			(digit): digit is number => digit !== undefined,
		)
		return Uint8Array.from(
			{ length: Math.floor(digits.length / 2) },
			(_, index) => ((digits[index * 2] ?? 0) << 4) | (digits[index * 2 + 1] ?? 0),
		)
	}

	// Parses an embedded Type 1 `/FontFile` (PFB or PFA) into charstrings, subroutines, and encoding.
	#parseType1Font(bytes: Uint8Array): PDFType1FontData | undefined {
		if (bytes.length < 16) return undefined
		const parts: Uint8Array[] = []
		if (bytes[0] === 0x80) {
			let pos = 0
			for (let seg = 0; seg < 16 && pos + 2 <= bytes.length; seg += 1) {
				if (bytes[pos] !== 0x80) break
				const segType = bytes[pos + 1] ?? 0
				if (segType === 3) break
				if (pos + 6 > bytes.length) break
				const len =
					(bytes[pos + 2] ?? 0) |
					((bytes[pos + 3] ?? 0) << 8) |
					((bytes[pos + 4] ?? 0) << 16) |
					((bytes[pos + 5] ?? 0) << 24)
				const start = pos + 6
				const end = Math.min(bytes.length, start + Math.max(0, len))
				parts.push(bytes.subarray(start, end))
				pos = end
			}
		} else {
			parts.push(bytes)
		}
		const totalLen = parts.reduce((sum, part) => sum + part.length, 0)
		const flat = new Uint8Array(totalLen)
		let writePos = 0
		for (let i = 0; i < parts.length; i += 1) {
			const part = parts[i]
			if (part === undefined) continue
			flat.set(part, writePos)
			writePos += part.length
		}
		const headText = decodeLatin1(flat.subarray(0, Math.min(flat.length, 65_536)))
		const fmMatch =
			/\/FontMatrix\s*\[\s*([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s*\]/u.exec(
				headText,
			)
		const fontMatrix: PDFMatrix =
			fmMatch !== null
				? [
						Number(fmMatch[1]),
						Number(fmMatch[2]),
						Number(fmMatch[3]),
						Number(fmMatch[4]),
						Number(fmMatch[5]),
						Number(fmMatch[6]),
					]
				: [0.001, 0, 0, 0.001, 0, 0]
		const encoding = new Map<number, string>()
		for (const match of headText.matchAll(/dup\s+(\d+)\s+\/([^\s/[\]{}()<>%]+)\s+put/gu)) {
			const code = Number(match[1])
			const name = match[2]
			if (name !== undefined && code >= 0 && code <= 255) encoding.set(code, name)
		}
		const eexecIdx = headText.indexOf('eexec')
		if (eexecIdx === -1) return undefined
		const afterEexec = eexecIdx + 5
		const eexecStart =
			flat[afterEexec] === 13 && flat[afterEexec + 1] === 10
				? afterEexec + 2
				: flat[afterEexec] === 10 || flat[afterEexec] === 13 || flat[afterEexec] === 32
					? afterEexec + 1
					: afterEexec
		const encryptedSlice = flat.subarray(eexecStart)
		const isHex = /^[0-9A-Fa-f\s]{16,}/u.test(decodeLatin1(encryptedSlice.subarray(0, 32)))
		const cipherBytes = isHex ? this.#parseHexBytes(encryptedSlice) : encryptedSlice
		const plain = this.#parseType1Cipher(cipherBytes, 55_665, 4)
		const plainText = decodeLatin1(plain)
		const lenIVMatch = /\/lenIV\s+(\d+)/u.exec(plainText)
		const lenIV = lenIVMatch !== null ? Number(lenIVMatch[1]) : 4
		const subrs: Array<Uint8Array<ArrayBuffer> | undefined> = []
		const subrsMatch =
			/\/Subrs\s+(\d+)\s+array([\s\S]*?)ND|\/Subrs\s+(\d+)\s+array([\s\S]*?)\|-/u.exec(plainText)
		if (subrsMatch !== null) {
			for (const m of plainText.matchAll(/dup\s+(\d+)\s+(\d+)\s+(?:RD|-\|)\s/gu)) {
				const idx = Number(m[1])
				const len = Number(m[2])
				const start = (m.index ?? 0) + m[0].length
				if (start + len <= plain.length) {
					subrs[idx] = this.#parseType1Cipher(plain.subarray(start, start + len), 4330, lenIV)
				}
			}
		}
		const charStrings = new Map<string, Uint8Array<ArrayBuffer>>()
		const csStart = plainText.indexOf('/CharStrings')
		if (csStart !== -1) {
			const csTail = plainText.slice(csStart)
			for (const m of csTail.matchAll(/\/([^\s/[\]{}()<>%]+)\s+(\d+)\s+(?:RD|-\|)\s/gu)) {
				const glyphName = m[1]
				const len = Number(m[2])
				const start = csStart + (m.index ?? 0) + m[0].length
				if (glyphName !== undefined && start + len <= plain.length) {
					charStrings.set(
						glyphName,
						this.#parseType1Cipher(plain.subarray(start, start + len), 4330, lenIV),
					)
				}
			}
		}
		return { lenIV, fontMatrix, subrs, charStrings, encoding }
	}

	// Parses a TrueType/OpenType SFNT font stream into table offsets and `cmap` glyph mappings.
	#parseTrueTypeFont(sfnt: Uint8Array): PDFTrueTypeFontData | undefined {
		if (sfnt.length < 12) return undefined
		const dv = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength)
		const numTables = dv.getUint16(4, false)
		if (12 + numTables * 16 > sfnt.length) return undefined
		const tables = new Map<string, readonly [offset: number, length: number]>()
		for (let i = 0; i < numTables; i += 1) {
			const rec = 12 + i * 16
			const tag = decodeLatin1(sfnt.subarray(rec, rec + 4))
			const off = dv.getUint32(rec + 8, false)
			const len = dv.getUint32(rec + 12, false)
			if (off + len <= sfnt.length) tables.set(tag, [off, len])
		}
		const head = tables.get('head')
		const unitsPerEm =
			head !== undefined && head[0] + 52 <= sfnt.length
				? dv.getUint16(head[0] + 18, false) || 1000
				: 1000
		const indexToLocFormat =
			head !== undefined && head[0] + 52 <= sfnt.length ? dv.getInt16(head[0] + 50, false) : 0
		const maxp = tables.get('maxp')
		const numGlyphs =
			maxp !== undefined && maxp[0] + 6 <= sfnt.length ? dv.getUint16(maxp[0] + 4, false) : 0
		const hhea = tables.get('hhea')
		const numberOfHMetrics =
			hhea !== undefined && hhea[0] + 36 <= sfnt.length ? dv.getUint16(hhea[0] + 34, false) : 0
		const glyfOffset = tables.get('glyf')?.[0] ?? 0
		const locaOffset = tables.get('loca')?.[0] ?? 0
		const hmtxOffset = tables.get('hmtx')?.[0] ?? 0

		const unicodeToGid = new Map<number, number>()
		const codeToGid = new Map<number, number>()
		const cmap = tables.get('cmap')
		if (cmap !== undefined && cmap[0] + 4 <= sfnt.length) {
			const cmapOff = cmap[0]
			const numSub = dv.getUint16(cmapOff + 2, false)
			for (let i = 0; i < numSub && cmapOff + 4 + (i + 1) * 8 <= sfnt.length; i += 1) {
				const rec = cmapOff + 4 + i * 8
				const platformId = dv.getUint16(rec, false)
				const encodingId = dv.getUint16(rec + 2, false)
				const subOff = cmapOff + dv.getUint32(rec + 4, false)
				if (subOff + 6 > sfnt.length) continue
				const fmt = dv.getUint16(subOff, false)
				const isUnicode =
					platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10))
				const target = isUnicode ? unicodeToGid : codeToGid
				if (fmt === 0 && subOff + 262 <= sfnt.length) {
					for (let c = 0; c < 256; c += 1) {
						const gid = sfnt[subOff + 6 + c] ?? 0
						if (gid !== 0 && !target.has(c)) target.set(c, gid)
					}
				} else if (fmt === 4 && subOff + 14 <= sfnt.length) {
					const segCount = dv.getUint16(subOff + 6, false) >>> 1
					const endCodesOff = subOff + 14
					const startCodesOff = endCodesOff + segCount * 2 + 2
					const deltasOff = startCodesOff + segCount * 2
					const rangeOffsOff = deltasOff + segCount * 2
					if (rangeOffsOff + segCount * 2 <= sfnt.length) {
						for (let s = 0; s < segCount; s += 1) {
							const startCode = dv.getUint16(startCodesOff + s * 2, false)
							const endCode = dv.getUint16(endCodesOff + s * 2, false)
							const idDelta = dv.getInt16(deltasOff + s * 2, false)
							const rangeOff = dv.getUint16(rangeOffsOff + s * 2, false)
							if (startCode === 0xffff && endCode === 0xffff) break
							for (let c = startCode; c <= endCode; c += 1) {
								const ptr = rangeOffsOff + s * 2 + rangeOff + (c - startCode) * 2
								const rawGlyph =
									rangeOff !== 0 && ptr + 2 <= sfnt.length ? dv.getUint16(ptr, false) : 0
								const gid =
									rangeOff === 0
										? (c + idDelta) & 0xffff
										: rawGlyph === 0
											? 0
											: (rawGlyph + idDelta) & 0xffff
								if (gid !== 0 && !target.has(c)) target.set(c, gid)
							}
						}
					}
				} else if (fmt === 6 && subOff + 10 <= sfnt.length) {
					const firstCode = dv.getUint16(subOff + 6, false)
					const entryCount = dv.getUint16(subOff + 8, false)
					for (let k = 0; k < entryCount && subOff + 10 + k * 2 + 2 <= sfnt.length; k += 1) {
						const gid = dv.getUint16(subOff + 10 + k * 2, false)
						if (gid !== 0 && !target.has(firstCode + k)) target.set(firstCode + k, gid)
					}
				} else if (fmt === 12 && subOff + 16 <= sfnt.length) {
					const numGroups = dv.getUint32(subOff + 12, false)
					for (let g = 0; g < numGroups && subOff + 16 + (g + 1) * 12 <= sfnt.length; g += 1) {
						const base = subOff + 16 + g * 12
						const startChar = dv.getUint32(base, false)
						const endChar = dv.getUint32(base + 4, false)
						const startGid = dv.getUint32(base + 8, false)
						const span = Math.min(65_536, endChar - startChar)
						for (let k = 0; k <= span; k += 1) {
							if (!target.has(startChar + k)) target.set(startChar + k, startGid + k)
						}
					}
				}
			}
		}
		const cffTable = tables.get('CFF ')
		const cff =
			cffTable !== undefined
				? this.#parseCFFFont(sfnt.subarray(cffTable[0], cffTable[0] + cffTable[1]))
				: undefined

		return {
			sfnt: new Uint8Array(sfnt),
			unitsPerEm,
			indexToLocFormat,
			glyfOffset,
			locaOffset,
			numGlyphs,
			hmtxOffset,
			numberOfHMetrics,
			unicodeToGid,
			codeToGid,
			...(cff !== undefined ? { cff } : {}),
		}
	}
}
