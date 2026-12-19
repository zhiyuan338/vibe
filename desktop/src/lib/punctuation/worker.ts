import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import type { Reply, Work } from './index'
import { restorePunctuation } from './restore'

// Bundle the runtime with Vibe. No CDN, shared memory or cross-origin isolation.
env.wasm.numThreads = 1
env.wasm.wasmPaths = { wasm: new URL(wasm, self.location.href).href }

async function run({ segments, vocabulary, weights }: Work) {
	const tokens: string[] = JSON.parse(new TextDecoder().decode(vocabulary))
	const vocab = new Map(tokens.map((token, index) => [token, index]))
	const session = await InferenceSession.create(new Uint8Array(weights), { executionProviders: ['wasm'] })
	const [input, length] = session.inputNames
	return restorePunctuation(segments, vocab, async (ids) => {
		const result = await session.run({
			[input]: new Tensor('int32', Int32Array.from(ids), [1, ids.length]),
			[length]: new Tensor('int32', Int32Array.of(ids.length), [1]),
		})
		const logits = result[session.outputNames[0]]
		if (logits.type !== 'float32' || logits.data.length !== ids.length * 6) throw new Error('Unexpected punctuation logits')
		const data = logits.data
		return ids.map((_, i) => {
			const offset = i * 6
			let label = 0
			for (let j = 1; j < 6; j++) if (data[offset + j] > data[offset + label]) label = j
			return label
		})
	})
}

self.onmessage = async ({ data }: MessageEvent<Work>) => {
	try {
		self.postMessage({ segments: await run(data) } satisfies Reply)
	} catch (error) {
		self.postMessage({ error: String(error) } satisfies Reply)
	}
}
