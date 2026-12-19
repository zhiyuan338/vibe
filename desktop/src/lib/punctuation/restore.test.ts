import { describe, expect, it, vi } from 'vitest'
import type { Segment } from '../transcript'
import { restorePunctuation } from './restore'

const vocabulary = ['<unk>', '你', '好', '吗', '我', '很', 'hello', 'world', 'vibe', "don't"]
const vocab = new Map(vocabulary.map((word, id) => [word, id]))
const line = (text: string, start = 0, speaker?: number): Segment => ({ text, start, stop: start + 100, speaker })
const texts = (segments: Segment[]) => segments.map((segment) => segment.text)

describe('restorePunctuation', () => {
	it('uses context across ASR cuts, inserts before spaces and keeps words and timestamps aligned', async () => {
		const segments = [line(' 你', 0, 0), { ...line('好 吗 我很好  ', 100, 0), words: [line(' 好吗我', 100), line(' 很好', 150)] }]
		const predict = vi.fn(async () => [1, 1, 4, 1, 1, 3])
		const result = await restorePunctuation(segments, vocab, predict)
		expect(predict).toHaveBeenCalledExactlyOnceWith([1, 2, 3, 4, 5, 2])
		expect(result).toEqual([segments[0], { ...segments[1], text: '好 吗？ 我很好。  ', words: [line(' 好吗？我', 100), line(' 很好。', 150)] }])
		expect(segments[1].words?.[0].text).toBe(' 好吗我')
		expect(segments[1].text).toBe('好 吗 我很好  ')
	})

	it('preserves existing punctuation including marks across segments and is idempotent', async () => {
		const segments = [line('你好 '), line('，我很好！'), line('  你好吗？')]
		const predict = async () => [1, 2, 1, 1, 3, 1, 1, 4]
		expect(await restorePunctuation(segments, vocab, predict)).toEqual(segments)
		const bare = [line('你好我很好你好吗')]
		const result = await restorePunctuation(bare, vocab, predict)
		expect(texts(result)).toEqual(['你好，我很好。你好吗？'])
		expect(await restorePunctuation(result, vocab, predict)).toEqual(result)
	})

	it('models a speaker change or long pause as a new turn, using English marks for English text', async () => {
		const segments = [line('Hello WORLD', 0, 0), line('你 好', 100, 1), line('Hello', 400, 1)]
		const predict = vi.fn(async (ids: number[]) => ids.map(() => 1))
		predict.mockResolvedValueOnce([2, 4]).mockResolvedValueOnce([5, 2])
		const result = await restorePunctuation(segments, vocab, predict)
		expect(predict.mock.calls).toEqual([[[6, 7]], [[1, 2]], [[6]]])
		expect(texts(result)).toEqual(['Hello, WORLD?', '你、 好。', 'Hello.'])
	})

	it('keeps unknown tokens, numbers, names, contractions, mixed scripts and Unicode offsets verbatim', async () => {
		const predict = vi.fn(async () => [1, 2, 1, 1, 1, 1, 0, 1, 4])
		const result = await restorePunctuation([line('你好ViBe V3-Turbo 3,500.20 O’Neil DON’T 𠀀吗')], vocab, predict)
		expect(predict).toHaveBeenCalledExactlyOnceWith([1, 2, 8, 0, 0, 0, 9, 0, 3])
		expect(texts(result)).toEqual(['你好，ViBe V3-Turbo 3,500.20 O’Neil DON’T 𠀀吗？'])
	})

	it('skips empty, punctuation-only and unsupported input without inference', async () => {
		const segments = [line(' '), line('...'), line('これは日本語です'), line('안녕하세요'), line('🙂')]
		const predict = vi.fn(async () => [])
		expect(await restorePunctuation(segments, vocab, predict)).toEqual(segments)
		expect(await restorePunctuation([], vocab, predict)).toEqual([])
		expect(predict).not.toHaveBeenCalled()
	})

	it('drops stale unalignable word timings only on changed segments', async () => {
		const stale = { ...line('hello'), words: [line('bye')] }
		const result = await restorePunctuation([stale], vocab, async () => [3])
		expect(result).toEqual([line('hello.')])
		expect(result[0]).not.toHaveProperty('words')
		expect(stale.words[0].text).toBe('bye')
	})

	it('overlaps bounded windows, emitting each prediction exactly once and discarding artificial edge predictions', async () => {
		const predict = vi.fn(async (ids: number[]) => ids.map((id, i) => (i === 0 || i === ids.length - 1 ? 3 : id === 2 ? 2 : 1)))
		const result = await restorePunctuation([line('你好'.repeat(501))], vocab, predict)
		expect(predict.mock.calls.length).toBeGreaterThan(1)
		expect(predict.mock.calls.every(([ids]) => ids.length <= 200)).toBe(true)
		expect(texts(result)).toEqual(['你。好，' + '你好，'.repeat(499) + '你好。'])
	})

	it.each([[[]], [[1, 4]], [[-1]], [[6]], [[NaN]]])('rejects invalid model output %j', async (labels) => {
		await expect(restorePunctuation([line('你')], vocab, async () => labels)).rejects.toThrow('Invalid punctuation predictions')
	})

	it('propagates inference failure without applying partial edits', async () => {
		const segments = [line('你', 0, 0), line('好', 100, 1)]
		const predict = vi.fn().mockResolvedValueOnce([2]).mockRejectedValueOnce(new Error('inference failed'))
		await expect(restorePunctuation(segments, vocab, predict)).rejects.toThrow('inference failed')
		expect(texts(segments)).toEqual(['你', '好'])
	})
})
