import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Segment } from '../transcript'
import { cleanSegments } from './cleanup'
import { DEFAULT_AI } from './config'

const fetchMock = vi.fn()
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...args: unknown[]) => fetchMock(...args) }))
afterEach(() => fetchMock.mockReset())

const connection = DEFAULT_AI.connection
function line(text: string): Segment {
	return { start: 1200, stop: 1540, speaker: 5, text, words: [{ start: 1200, stop: 1540, text }] }
}

function reply(text: string) {
	return Response.json({ content: [{ text }], stop_reason: 'end_turn' })
}

function payload(body: string): string {
	const prompt: string = JSON.parse(body).messages[0].content
	return prompt.slice(prompt.lastIndexOf('\n') + 1)
}

describe('cleanSegments', () => {
	it('recovers dropped punctuation after removing fillers, including quoted speech', async () => {
		const source = [' 嗯，大家好， ', '你有空吗？', '我觉得，呃，我觉得不会。', '“可以吗？”', 'Oh, hi!', 'Go on…']
		fetchMock.mockResolvedValueOnce(reply('[[0,"大家好"],[1,"你有空吗"],[2,"我觉得不会"],[3,"“可以吗”"],[4,"Hi."],[5,"Go on"]]'))
		const result = await cleanSegments(source.map(line), connection)
		expect(result.map((segment) => segment.text)).toEqual([' 大家好， ', '你有空吗？', '我觉得不会。', '“可以吗？”', 'Hi.', 'Go on…'])
	})

	it('only sends numbered text, preserves timing and speakers, and invalidates stale word timings', async () => {
		const original = [line(' 早安今天是12月19日 '), line('  '), line('Hello!')]
		fetchMock.mockResolvedValueOnce(reply('```json\n[[0,"早安，今天是12月19日。"], [2,"Hello!"]]\n```'))
		const cleaned = await cleanSegments(original, connection)
		expect(JSON.parse(payload(fetchMock.mock.calls[0][1].body))).toEqual([
			[0, '早安今天是12月19日'],
			[2, 'Hello!'],
		])
		expect(cleaned[0]).toEqual({ start: 1200, stop: 1540, speaker: 5, text: ' 早安，今天是12月19日。 ' })
		expect(cleaned[1]).toBe(original[1])
		expect(cleaned[2]).toBe(original[2])
		expect(original[0]).toEqual(line(' 早安今天是12月19日 '))
	})

	it('sends nothing for a blank transcript or an unusable context', async () => {
		const blank = [line('\t')]
		expect(await cleanSegments(blank, connection)).toEqual(blank)
		await expect(cleanSegments([line('hi')], { ...connection, contextTokens: 64 })).rejects.toThrow(/context/)
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('splits even oversized Unicode lines within the output budget, including JSON escaping', async () => {
		const segments = [line('你好🙂'.repeat(280)), line('abc "def" $& \n'.repeat(120)), line('שלום עולם')]
		fetchMock.mockImplementation((_url, { body }) => {
			const rows = payload(body)
			expect(new TextEncoder().encode(rows).length).toBeLessThanOrEqual(768)
			expect(rows).not.toMatch(/\\u[dD][89a-fA-F]\w\w/)
			return reply(rows)
		})
		expect(await cleanSegments(segments, { ...connection, contextTokens: 4096 })).toEqual(segments)
		expect(fetchMock.mock.calls.length).toBeGreaterThan(2)
	})

	it.each(['', '[[0,"a"]]', '[[0,"a"],[0,"b"]]', '[[1,"a"],[0,"b"]]', '[[0,"a"],[1," "]]', '[[0,"a"],[1,1]]', '[[0,"a"],[1,"b"]] More'])(
		'rejects malformed, missing, duplicate, reordered or empty rows (%s)',
		async (answer) => {
			fetchMock.mockResolvedValueOnce(reply(answer))
			await expect(cleanSegments([line('a'), line('b')], connection)).rejects.toThrow(/every input line/)
		},
	)

	it.each([
		{ platform: 'ollama', response: { done_reason: 'length', response: '[[0,"Hi!"]]' } },
		{ platform: 'openai', response: { choices: [{ finish_reason: 'length', message: { content: '[[0,"Hi!"]]' } }] } },
		{ platform: 'claude', response: { stop_reason: 'max_tokens', content: [{ text: '[[0,"Hi!"]]' }] } },
	] as const)('rejects truncated $platform answers even when valid JSON', async ({ platform, response }) => {
		fetchMock.mockResolvedValueOnce(Response.json(response))
		await expect(cleanSegments([line('hi')], { ...connection, platform })).rejects.toThrow(/incomplete/)
	})

	it('discards earlier batches when the next request fails', async () => {
		const lines = [line('a'.repeat(500)), line('b'.repeat(500))]
		fetchMock.mockResolvedValueOnce(reply('[[0,"A"]]')).mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
		await expect(cleanSegments(lines, { ...connection, contextTokens: 4096 })).rejects.toThrow(/503/)
		expect(lines[0]).toEqual(line('a'.repeat(500)))
	})

	it('propagates cancellation and never sends the next batch', async () => {
		const controller = new AbortController()
		fetchMock.mockImplementationOnce((_url, { signal }) => {
			controller.abort()
			expect(signal.aborted).toBe(true)
			return reply('[[0,"A"]]')
		})
		await expect(
			cleanSegments([line('a'.repeat(500)), line('b'.repeat(500))], { ...connection, contextTokens: 4096 }, controller.signal),
		).rejects.toMatchObject({ name: 'AbortError' })
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it('detaches finished requests before the review closes', async () => {
		const controller = new AbortController()
		fetchMock.mockResolvedValueOnce(reply('[[0,"Hi!"]]'))
		await cleanSegments([line('hi')], connection, controller.signal)
		controller.abort()
		expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false)
	})
})
