import type {
	PDFCFFFontData,
	PDFCharstringOutcome,
	PDFFontProgramInterface,
	PDFOutline,
	PDFOutlineSegment,
	PDFResolvedFont,
	PDFTrueTypeFontData,
	PDFType1FontData,
} from '../types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { PDF_GLYPH_NAME_UNICODE, PDF_STANDARD_ENCODING_NAMES } from '../constants.js'
import { PDFError } from '../errors.js'
import { computePDFCFFSubrBias, readPDFTrueTypeCoords, resolvePDFCIDGlyphId } from '../helpers.js'
import { parsePDFCFFFont, parsePDFTrueTypeFont, parsePDFType1Font } from '../parsers.js'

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
		this.#trueType = sfnt ? parsePDFTrueTypeFont(bytes) : undefined
		this.#cff = this.#trueType?.cff ?? (sfnt || type1 ? undefined : parsePDFCFFFont(bytes))
		this.#type1 = type1 ? parsePDFType1Font(bytes) : undefined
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
				return this.#extractTrueTypeOutline(trueType, resolvePDFCIDGlyphId(font, code))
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

	// Executes a single CFF Type 2 charstring byte slice, recursively invoking subroutines up to depth 16.
	#execType2Slice(
		font: PDFCFFFontData,
		localSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>,
		bytes: Uint8Array,
		initial: readonly number[],
		segments: PDFOutlineSegment[],
		state: { x: number; y: number; open: boolean; hasWidth: boolean; nStems: number },
		depth: number,
	): PDFCharstringOutcome {
		if (depth > 16) return { done: true, stack: initial }
		let pos = 0
		let stack = initial
		for (let at = 0; at < bytes.length; at = pos) {
			const b0 = bytes[at] ?? 0
			if (b0 >= 32 && b0 <= 246) {
				stack = [...stack, b0 - 139]
				pos += 1
			} else if (b0 >= 247 && b0 <= 250 && pos + 1 < bytes.length) {
				stack = [...stack, (b0 - 247) * 256 + (bytes[pos + 1] ?? 0) + 108]
				pos += 2
			} else if (b0 >= 251 && b0 <= 254 && pos + 1 < bytes.length) {
				stack = [...stack, -(b0 - 251) * 256 - (bytes[pos + 1] ?? 0) - 108]
				pos += 2
			} else if (b0 === 28 && pos + 2 < bytes.length) {
				const raw = ((bytes[pos + 1] ?? 0) << 8) | (bytes[pos + 2] ?? 0)
				stack = [...stack, raw >= 0x8000 ? raw - 0x10000 : raw]
				pos += 3
			} else if (b0 === 255 && pos + 4 < bytes.length) {
				const raw =
					((bytes[pos + 1] ?? 0) << 24) |
					((bytes[pos + 2] ?? 0) << 16) |
					((bytes[pos + 3] ?? 0) << 8) |
					(bytes[pos + 4] ?? 0)
				stack = [...stack, (raw | 0) / 65_536]
				pos += 5
			} else if (b0 === 12 && pos + 1 < bytes.length) {
				const b1 = bytes[pos + 1] ?? 0
				pos += 2
				const top = stack.at(-1)
				const below = stack.at(-2)
				if (b1 === 12) {
					stack = [...stack.slice(0, -2), (top ?? 1) === 0 ? 0 : (below ?? 0) / (top ?? 1)]
				} else if (b1 === 9) {
					stack = [...stack.slice(0, -1), Math.abs(top ?? 0)]
				} else if (b1 === 10) {
					stack = [...stack.slice(0, -2), (below ?? 0) + (top ?? 0)]
				} else if (b1 === 11) {
					stack = [...stack.slice(0, -2), (below ?? 0) - (top ?? 0)]
				} else if (b1 === 14) {
					stack = [...stack.slice(0, -1), -(top ?? 0)]
				} else if (b1 === 24) {
					stack = [...stack.slice(0, -2), (below ?? 0) * (top ?? 0)]
				} else if (b1 === 26) {
					stack = [...stack.slice(0, -1), Math.sqrt(Math.max(0, top ?? 0))]
				} else if (b1 === 18) {
					stack = stack.slice(0, -1)
				} else if (b1 === 27) {
					stack = [...stack, top ?? 0]
				} else if (b1 === 28) {
					stack = [...stack.slice(0, -2), top ?? 0, below ?? 0]
				} else if (b1 === 34 && stack.length >= 7) {
					const vals = stack.slice(0, 7)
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
					stack = []
				} else if (b1 === 35 && stack.length >= 13) {
					const vals = stack.slice(0, 13)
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
					stack = []
				} else if (b1 === 36 && stack.length >= 9) {
					const vals = stack.slice(0, 9)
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
					stack = []
				} else if (b1 === 37 && stack.length >= 11) {
					const vals = stack.slice(0, 11)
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
					stack = []
				} else {
					stack = []
				}
			} else {
				pos += 1
				if (b0 === 10 || b0 === 29) {
					const subrs = b0 === 10 ? localSubrs : font.globalSubrs
					const sub = subrs[(stack.at(-1) ?? 0) + computePDFCFFSubrBias(subrs.length)]
					stack = stack.slice(0, -1)
					if (sub !== undefined) {
						const called = this.#execType2Slice(
							font,
							localSubrs,
							sub,
							stack,
							segments,
							state,
							depth + 1,
						)
						stack = called.stack
						if (called.done) return { done: true, stack }
					}
				} else if (b0 === 11) {
					return { done: false, stack }
				} else if (b0 === 14) {
					if (state.open) segments.push({ command: 'Z' })
					return { done: true, stack: [] }
				} else if (b0 === 1 || b0 === 3 || b0 === 18 || b0 === 23) {
					if (!state.hasWidth && stack.length % 2 === 1) stack = stack.slice(1)
					state.hasWidth = true
					state.nStems += stack.length >>> 1
					stack = []
				} else if (b0 === 19 || b0 === 20) {
					if (!state.hasWidth && stack.length % 2 === 1) stack = stack.slice(1)
					state.hasWidth = true
					state.nStems += stack.length >>> 1
					stack = []
					pos += Math.ceil(state.nStems / 8)
				} else if (b0 === 21) {
					if (!state.hasWidth && stack.length > 2) stack = stack.slice(1)
					state.hasWidth = true
					if (state.open) segments.push({ command: 'Z' })
					state.x += stack[0] ?? 0
					state.y += stack[1] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack = []
				} else if (b0 === 22) {
					if (!state.hasWidth && stack.length > 1) stack = stack.slice(1)
					state.hasWidth = true
					if (state.open) segments.push({ command: 'Z' })
					state.x += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack = []
				} else if (b0 === 4) {
					if (!state.hasWidth && stack.length > 1) stack = stack.slice(1)
					state.hasWidth = true
					if (state.open) segments.push({ command: 'Z' })
					state.y += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack = []
				} else if (b0 === 5) {
					for (let i = 0; i + 1 < stack.length; i += 2) {
						state.x += stack[i] ?? 0
						state.y += stack[i + 1] ?? 0
						segments.push({ command: 'L', x: state.x, y: state.y })
					}
					stack = []
				} else if (b0 === 6 || b0 === 7) {
					for (let i = 0; i < stack.length; i += 1) {
						const isHoriz = b0 === 6 ? i % 2 === 0 : i % 2 === 1
						if (isHoriz) state.x += stack[i] ?? 0
						else state.y += stack[i] ?? 0
						segments.push({ command: 'L', x: state.x, y: state.y })
					}
					stack = []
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
					stack = []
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
					stack = []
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
					stack = []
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
					stack = []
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
					stack = []
				} else {
					stack = []
				}
			}
		}
		return { done: false, stack }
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
		const segments: PDFOutlineSegment[] = []
		const state = { x: 0, y: 0, open: false, hasWidth: false, nStems: 0 }
		this.#execType2Slice(font, localSubrs, charBytes, [], segments, state, 0)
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
		initial: readonly number[],
		psStack: number[],
		segments: PDFOutlineSegment[],
		state: { x: number; y: number; open: boolean },
		depth: number,
	): PDFCharstringOutcome {
		if (depth > 16) return { done: true, stack: initial }
		let pos = 0
		let stack = initial
		for (let at = 0; at < bytes.length; at = pos) {
			const b0 = bytes[at] ?? 0
			if (b0 >= 32 && b0 <= 246) {
				stack = [...stack, b0 - 139]
				pos += 1
			} else if (b0 >= 247 && b0 <= 250 && pos + 1 < bytes.length) {
				stack = [...stack, (b0 - 247) * 256 + (bytes[pos + 1] ?? 0) + 108]
				pos += 2
			} else if (b0 >= 251 && b0 <= 254 && pos + 1 < bytes.length) {
				stack = [...stack, -(b0 - 251) * 256 - (bytes[pos + 1] ?? 0) - 108]
				pos += 2
			} else if (b0 === 255 && pos + 4 < bytes.length) {
				const raw =
					((bytes[pos + 1] ?? 0) << 24) |
					((bytes[pos + 2] ?? 0) << 16) |
					((bytes[pos + 3] ?? 0) << 8) |
					(bytes[pos + 4] ?? 0)
				stack = [...stack, raw | 0]
				pos += 5
			} else if (b0 === 12 && pos + 1 < bytes.length) {
				const b1 = bytes[pos + 1] ?? 0
				pos += 2
				if (b1 === 7) {
					state.x = stack[0] ?? 0
					state.y = stack[1] ?? 0
					stack = []
				} else if (b1 === 12) {
					const num2 = stack.at(-1) ?? 1
					const num1 = stack.at(-2) ?? 0
					stack = [...stack.slice(0, -2), num2 === 0 ? 0 : num1 / num2]
				} else if (b1 === 16) {
					const otherSubr = stack.at(-1) ?? 0
					const rest = stack.slice(0, -2)
					const count = Math.max(0, Math.trunc(stack.at(-2) ?? 0) || 0)
					const cut = Math.max(0, rest.length - count)
					const args = rest.slice(cut, cut + count)
					stack = [...rest.slice(0, cut), ...rest.slice(cut + count)]
					if (otherSubr === 0 && args.length >= 3) {
						psStack.push(args[0] ?? 0, args[1] ?? 0)
					} else {
						for (let k = args.length - 1; k >= 0; k -= 1) psStack.push(args[k] ?? 0)
					}
				} else if (b1 === 17) {
					stack = [...stack, psStack.pop() ?? 0]
				} else {
					stack = []
				}
			} else {
				pos += 1
				if (b0 === 10) {
					const sub = font.subrs[stack.at(-1) ?? 0]
					stack = stack.slice(0, -1)
					if (sub !== undefined) {
						const called = this.#execType1Slice(
							font,
							sub,
							stack,
							psStack,
							segments,
							state,
							depth + 1,
						)
						stack = called.stack
						if (called.done) return { done: true, stack }
					}
				} else if (b0 === 11) {
					return { done: false, stack }
				} else if (b0 === 14) {
					if (state.open) segments.push({ command: 'Z' })
					return { done: true, stack: [] }
				} else if (b0 === 9) {
					if (state.open) {
						segments.push({ command: 'Z' })
						state.open = false
					}
					stack = []
				} else if (b0 === 13) {
					state.x = stack[0] ?? 0
					state.y = 0
					stack = []
				} else if (b0 === 21) {
					state.x += stack[0] ?? 0
					state.y += stack[1] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack = []
				} else if (b0 === 22) {
					state.x += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack = []
				} else if (b0 === 4) {
					state.y += stack[0] ?? 0
					segments.push({ command: 'M', x: state.x, y: state.y })
					state.open = true
					stack = []
				} else if (b0 === 5) {
					state.x += stack[0] ?? 0
					state.y += stack[1] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
					stack = []
				} else if (b0 === 6) {
					state.x += stack[0] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
					stack = []
				} else if (b0 === 7) {
					state.y += stack[0] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
					stack = []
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
					stack = []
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
					stack = []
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
					stack = []
				} else {
					stack = []
				}
			}
		}
		return { done: false, stack }
	}

	// Extracts normalized font-space vector outline segments for a Type 1 glyph by name.
	#extractType1Outline(font: PDFType1FontData, glyphName: string): PDFOutline {
		const bytes = font.charStrings.get(glyphName)
		if (bytes === undefined) return []
		const psStack: number[] = []
		const segments: PDFOutlineSegment[] = []
		const state = { x: 0, y: 0, open: false }
		this.#execType1Slice(font, bytes, [], psStack, segments, state, 0)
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
		if (font.composite) return resolvePDFCIDGlyphId(font, code)
		const name =
			font.codeToName.get(code) ?? this.#glyphNames.get(font.codeToUnicode.get(code) ?? code)
		if (name !== undefined && cff.nameToGid.has(name)) {
			return cff.nameToGid.get(name) ?? 0
		}
		return cff.codeToGid.get(code) ?? code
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
			// A component record spans at most 16 bytes, so this window holds the 64 components the format allows.
			const limit = Math.min(sfnt.length, start + 10 + 64 * 16)
			for (let at = pos; at + 4 <= limit; at = pos) {
				const flags = dv.getUint16(at, false)
				const compGid = dv.getUint16(at + 2, false)
				pos = at + 4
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
		for (let at = flagsStart; at < sfnt.length && flags.length < numPts; at = flagsPos) {
			const fl = sfnt[at] ?? 0
			flagsPos = at + 1
			flags.push(fl)
			if ((fl & 8) !== 0 && flagsPos < sfnt.length) {
				const rep = sfnt[flagsPos] ?? 0
				flagsPos += 1
				for (let r = 0; r < rep && flags.length < numPts; r += 1) flags.push(fl)
			}
		}
		if (flags.length < numPts) return []
		const [xs, ysPos] = readPDFTrueTypeCoords(sfnt, dv, flags, flagsPos, 2, 16, invEm)
		const [ys] = readPDFTrueTypeCoords(sfnt, dv, flags, ysPos, 4, 32, invEm)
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
				for (let at = idx; at < count; at = idx) {
					const cur = first + at
					const curOn = ((flags[cur] ?? 0) & 1) !== 0
					const curX = xs[cur] ?? 0
					const curY = ys[cur] ?? 0
					if (curOn) {
						out.push({ command: 'L', x: curX, y: curY })
						idx = at + 1
					} else {
						const nextIdx = (at + 1) % count
						const next = first + nextIdx
						const nextOn = ((flags[next] ?? 0) & 1) !== 0
						const nextX = xs[next] ?? 0
						const nextY = ys[next] ?? 0
						if (nextOn) {
							out.push({ command: 'Q', x1: curX, y1: curY, x: nextX, y: nextY })
							idx = at + 2
						} else {
							out.push({
								command: 'Q',
								x1: curX,
								y1: curY,
								x: (curX + nextX) * 0.5,
								y: (curY + nextY) * 0.5,
							})
							idx = at + 1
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
}
