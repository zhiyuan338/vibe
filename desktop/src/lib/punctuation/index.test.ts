import { invoke } from '@tauri-apps/api/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { punctuate } from './index'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const lines = [{ text: '你好', start: 0, stop: 100 }]
const post = vi.fn()
const terminate = vi.fn()
class TestWorker {
	postMessage = post
	terminate = terminate
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.resetAllMocks()
})

describe('punctuation worker', () => {
	it('skips blank transcripts and already cancelled jobs', async () => {
		await expect(punctuate([])).resolves.toEqual([])
		await expect(punctuate(lines, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
		expect(invoke).not.toHaveBeenCalled()
	})

	it('leaves the queue free on cancellation during a download and allows the next request to retry', async () => {
		const controller = new AbortController()
		let finish!: () => void
		vi.mocked(invoke).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = () => resolve(new ArrayBuffer(1))
				}),
		)
		const pending = punctuate(lines, controller.signal)
		await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce())
		controller.abort()
		await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
		finish()
		vi.mocked(invoke).mockRejectedValueOnce(new Error('offline'))
		await expect(punctuate(lines)).rejects.toThrow('offline')
		expect(invoke).toHaveBeenCalledTimes(2)
	})

	it('loads only pinned assets through IPC and frees the worker on abort', async () => {
		vi.stubGlobal('Worker', TestWorker)
		vi.mocked(invoke).mockImplementation(async () => new ArrayBuffer(4))
		const controller = new AbortController()
		const pending = punctuate(lines, controller.signal)
		await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
		expect(vi.mocked(invoke).mock.calls).toEqual([
			['punctuation_asset', { vocabulary: true }],
			['punctuation_asset', { vocabulary: false }],
		])
		controller.abort()
		await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
		expect(terminate).toHaveBeenCalledOnce()
	})
})
