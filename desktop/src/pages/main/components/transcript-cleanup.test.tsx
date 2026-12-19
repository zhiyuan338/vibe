// @vitest-environment jsdom

import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { cleanSegments } from '~/lib/ai/cleanup'
import { DEFAULT_AI } from '~/lib/ai/config'
import { punctuate } from '~/lib/punctuation'
import { m } from '~/paraglide/messages.js'
import type { Job } from '../hooks/queue-types'
import TranscriptCleanup from './transcript-cleanup'

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('~/lib/punctuation', () => ({ punctuate: vi.fn() }))
vi.mock('~/lib/ai/cleanup', () => ({ cleanSegments: vi.fn() }))

const job: Job = { id: 'a', name: 'first', path: 'first.wav', status: 'done', progress: 100, segments: [{ start: 0, stop: 200, text: '今天天气好吗' }] }
const result = [{ ...job.segments[0], text: '今天天气好吗？' }]
const local = { ...DEFAULT_AI.connection, platform: 'ollama' as const, model: 'local-model' }
const apply = vi.fn()

function actions(selected = job, connection = DEFAULT_AI.connection) {
	return (
		<TooltipProvider>
			<TranscriptCleanup key={selected.id} job={selected} connection={connection} onApply={apply} />
		</TooltipProvider>
	)
}

afterEach(() => {
	cleanup()
	vi.resetAllMocks()
})

describe('transcript cleanup', () => {
	it('punctuates locally and allows copying without committing the preview', async () => {
		vi.mocked(punctuate).mockResolvedValue(result)
		render(actions())
		fireEvent.click(screen.getByText(m.localPunctuate()))
		expect(punctuate).toHaveBeenCalledWith(job.segments, expect.any(AbortSignal))
		expect(cleanSegments).not.toHaveBeenCalled()
		expect(await screen.findByText(result[0].text)).toBeTruthy()
		expect(screen.getByText(job.segments[0].text)).toBeTruthy()
		fireEvent.click(screen.getByText(m.copy()))
		expect(writeText).toHaveBeenCalledWith(result[0].text + '\n')
		fireEvent.click(screen.getByText(m.cancel()))
		expect(apply).not.toHaveBeenCalled()
	})

	it('identifies the destination, sends only on click, and applies only on approval', async () => {
		vi.mocked(cleanSegments).mockResolvedValue(result)
		render(actions(job, local))
		expect(screen.getByText('localhost:11434')).toBeTruthy()
		expect(cleanSegments).not.toHaveBeenCalled()
		fireEvent.click(screen.getByText(m.aiCleanup()))
		expect(cleanSegments).toHaveBeenCalledWith(job.segments, local, expect.any(AbortSignal))
		const replace = await screen.findByText(m.transcriptApply())
		expect(apply).not.toHaveBeenCalled()
		fireEvent.click(replace)
		expect(apply).toHaveBeenCalledWith(job.id, result)
	})

	it.each(['claude', 'openai'] as const)('opens settings instead of sending to unconfigured %s', (platform) => {
		const settings = vi.fn()
		window.addEventListener('vibe:open-settings', settings, { once: true })
		render(actions(job, { ...DEFAULT_AI.connection, platform }))
		fireEvent.click(screen.getByText(m.aiCleanup()))
		expect(settings).toHaveBeenCalledWith(expect.objectContaining({ detail: { scrollTo: 'ai' } }))
		expect(cleanSegments).not.toHaveBeenCalled()
	})

	it('does not overwrite edits made after the request started', async () => {
		vi.mocked(cleanSegments).mockResolvedValue(result)
		const { rerender } = render(actions(job, local))
		fireEvent.click(screen.getByText(m.aiCleanup()))
		rerender(actions({ ...job, segments: [{ ...job.segments[0], text: 'edited' }] }, local))
		expect(await screen.findByText(m.transcriptStale())).toBeTruthy()
		const replace = screen.getByText(m.transcriptApply()) as HTMLButtonElement
		expect(replace.disabled).toBe(true)
		fireEvent.click(replace)
		expect(apply).not.toHaveBeenCalled()
	})

	it.each(['cancel', 'switch'])('aborts pending work on %s and ignores late results', async (action) => {
		let resolve!: (value: typeof result) => void
		const pending = new Promise<typeof result>((done) => (resolve = done))
		vi.mocked(cleanSegments).mockReturnValue(pending)
		const { rerender } = render(actions(job, local))
		fireEvent.click(screen.getByText(m.aiCleanup()))
		const signal = vi.mocked(cleanSegments).mock.calls[0][2]
		if (action === 'switch') rerender(actions({ ...job, id: 'b' }, local))
		else fireEvent.click(screen.getByText(m.cancel()))
		expect(signal?.aborted).toBe(true)
		await act(async () => resolve(result))
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(apply).not.toHaveBeenCalled()
	})

	it('preserves the source on failure and allows retry', async () => {
		vi.mocked(cleanSegments).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(result)
		render(actions(job, local))
		fireEvent.click(screen.getByText(m.aiCleanup()))
		await waitFor(() => expect(toast.error).toHaveBeenCalled())
		expect(apply).not.toHaveBeenCalled()
		fireEvent.click(screen.getByText(m.aiCleanup()))
		expect(await screen.findByText(result[0].text)).toBeTruthy()
	})
})
