// Traces: src/core/helpers.ts:359-372
// Traces: src/browser/handlers.ts:99-121

interface PDFReadAbortState {
	phase: 'idle' | 'reading' | 'hashed' | 'returned' | 'aborted'
	aborted: 'no' | 'yes'
	abortedFlag: 'no' | 'yes'
	hashedAfterAbort: 'no' | 'yes'
	returnedAfterAbort: 'no' | 'yes'
}

const state: PDFReadAbortState = {
	phase: 'idle',
	aborted: 'no',
	abortedFlag: 'no',
	hashedAfterAbort: 'no',
	returnedAfterAbort: 'no',
}

export function beginBodyRead(): void {
	if (state.phase !== 'idle' || state.aborted === 'yes') return
	state.phase = 'reading'
}

export function abortMidRead(): void {
	if (state.phase !== 'reading' || state.aborted === 'yes') return
	state.aborted = 'yes'
	state.abortedFlag = 'yes'
}

export function keyOrHashBlob(): void {
	if (state.phase !== 'reading') return
	if (state.aborted === 'yes') return
	state.phase = 'hashed'
	state.hashedAfterAbort = state.abortedFlag
}

export function returnResponseBytes(): void {
	if (state.phase !== 'reading') return
	if (state.aborted === 'yes') return
	state.phase = 'returned'
	state.returnedAfterAbort = state.abortedFlag
}

export function rejectAborted(): void {
	if (state.phase !== 'reading' || state.aborted !== 'yes') return
	state.phase = 'aborted'
}

export function noHashAfterAbort(): boolean {
	return state.hashedAfterAbort !== 'yes'
}

export function noReturnAfterAbort(): boolean {
	return state.returnedAfterAbort !== 'yes'
}
