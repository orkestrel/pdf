// Traces: src/server/sources/PDFFileSource.ts:77-105
// Traces: src/server/sources/PDFFileSource.ts:132-187

interface PDFFileSourceLifecycleState {
	phase: 'idle' | 'reading' | 'cached' | 'piece2' | 'stopped'
	destroyed: 'no' | 'yes'
	destroyedFlag: 'no' | 'yes'
	cachedAfterDestroy: 'no' | 'yes'
	handleReadAfterDestroy: 'no' | 'yes'
}

const state: PDFFileSourceLifecycleState = {
	phase: 'idle',
	destroyed: 'no',
	destroyedFlag: 'no',
	cachedAfterDestroy: 'no',
	handleReadAfterDestroy: 'no',
}

export function beginRead(): void {
	if (state.phase !== 'idle' || state.destroyed === 'yes') return
	state.phase = 'reading'
}

export function destroySource(): void {
	if (state.phase !== 'reading' || state.destroyed === 'yes') return
	state.destroyed = 'yes'
	state.destroyedFlag = 'yes'
}

export function cacheBlock(): void {
	if (state.phase !== 'reading') return
	if (state.destroyed === 'yes') return
	state.phase = 'cached'
	state.cachedAfterDestroy = state.destroyedFlag
}

export function startNextPiece(): void {
	if (state.phase !== 'reading') return
	if (state.destroyed === 'yes') return
	state.phase = 'piece2'
	state.handleReadAfterDestroy = state.destroyedFlag
}

export function stopWithState(): void {
	if (state.phase !== 'reading' || state.destroyed !== 'yes') return
	state.phase = 'stopped'
}

export function noCacheInsertAfterDestroy(): boolean {
	return state.cachedAfterDestroy !== 'yes'
}

export function noHandleReadAfterDestroy(): boolean {
	return state.handleReadAfterDestroy !== 'yes'
}
