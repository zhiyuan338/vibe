import { invoke } from '@tauri-apps/api/core'
import type { Segment } from '../transcript'

export interface Work {
	segments: Segment[]
	vocabulary: ArrayBuffer
	weights: ArrayBuffer
}

export type Reply = { segments: Segment[] } | { error: string }

// A manual request can coincide with the queue's first download. Serialize reads
// so they never compete for a .part file or reuse a transferred ArrayBuffer.
let previous = Promise.resolve()

function assets(signal?: AbortSignal) {
	const pending = previous.then(async () => {
		signal?.throwIfAborted()
		const vocabulary = await invoke<ArrayBuffer>('punctuation_asset', { vocabulary: true })
		signal?.throwIfAborted()
		const weights = await invoke<ArrayBuffer>('punctuation_asset', { vocabulary: false })
		return { vocabulary, weights }
	})
	previous = pending.then(
		() => undefined,
		() => undefined,
	)
	return pending
}

export async function punctuate(segments: Segment[], signal?: AbortSignal): Promise<Segment[]> {
	signal?.throwIfAborted()
	if (!segments.some((segment) => segment.text.trim())) return segments
	let worker: Worker | undefined
	let cancel: (() => void) | undefined
	try {
		const cancelled = new Promise<never>((_, reject) => {
			cancel = () => reject(signal?.reason)
			signal?.addEventListener('abort', cancel, { once: true })
		})
		// Leave a shared download to finish in the cache. The queue can move on immediately.
		const { vocabulary, weights } = await Promise.race([assets(signal), cancelled])
		signal?.throwIfAborted()
		const active = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
		worker = active
		const inference = new Promise<Segment[]>((resolve, reject) => {
			active.onerror = (event) => reject(new Error(event.message || 'Punctuation worker failed'))
			active.onmessageerror = () => reject(new Error('Invalid punctuation worker response'))
			active.onmessage = ({ data }: MessageEvent<Reply>) => {
				if ('error' in data) reject(new Error(data.error))
				else resolve(data.segments)
			}
			active.postMessage({ segments, vocabulary, weights } satisfies Work, [vocabulary, weights])
		})
		return await Promise.race([inference, cancelled])
	} finally {
		if (cancel) signal?.removeEventListener('abort', cancel)
		// Drop both the WASM heap and the large vocabulary, even after cancellation.
		worker?.terminate()
	}
}
