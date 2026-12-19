// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { reportEngineMissing } from '~/lib/engine'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { deleteConfig, writeConfig } from '~/lib/config-store'
import { punctuate } from '~/lib/punctuation'
import { usePreferenceProvider } from '~/providers/preference'
import * as store from '~/lib/transcripts-store'
import * as exporter from '~/lib/auto-export'
import { ErrorModalContext } from '~/providers/error-modal'
import { reconcileProjectName, useTranscribeQueue } from './use-transcribe-queue'

const tauri = vi.hoisted(() => ({
	listeners: new Map<string, (event: { payload: unknown }) => void>(),
	emitted: [] as [string, unknown][],
	transcribeCalls: [] as Record<string, unknown>[],
	finishTranscribe: null as ((value: unknown) => void) | null,
	failTranscribe: null as ((error: unknown) => void) | null,
	loadModelError: null as unknown,
}))

vi.mock('@tauri-apps/api/core', () => ({
	invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
		if (command === 'load_model') {
			if (tauri.loadModelError) throw tauri.loadModelError
			return 'ok'
		}
		if (command === 'transcribe') {
			tauri.transcribeCalls.push(args)
			return new Promise((resolve, reject) => {
				tauri.finishTranscribe = resolve
				tauri.failTranscribe = reject
			})
		}
		return null
	}),
}))
vi.mock('@tauri-apps/api/event', () => ({
	emit: vi.fn(async (event: string, payload?: unknown) => void tauri.emitted.push([event, payload])),
	listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
		tauri.listeners.set(event, handler)
		return () => tauri.listeners.delete(event)
	}),
}))
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({ unminimize: vi.fn(), setFocus: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }))
vi.mock('~/lib/punctuation', () => ({ punctuate: vi.fn() }))
vi.mock('~/assets/success.mp3', () => ({ default: '' }))
vi.mock('~/lib/analytics', () => ({
	errorCode: vi.fn(),
	trackGpuOutOfMemory: vi.fn(),
	trackTranscribeCancelled: vi.fn(),
	trackTranscribeFailed: vi.fn(),
	trackTranscribeStarted: vi.fn(),
	trackTranscribeSucceeded: vi.fn(),
}))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { queue: 'queue' }, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))
vi.mock('~/lib/notify', () => ({ notify: vi.fn() }))
vi.mock('~/lib/engine', () => ({ reportEngineMissing: vi.fn() }))
vi.mock('~/lib/gpu-memory', () => ({ runsOnCpuHere: () => false, rememberGpuOutOfMemory: vi.fn() }))
vi.mock('~/providers/model-gates', () => ({ useModelGates: () => ({ ensureDiarizeModel: vi.fn(async () => true) }) }))
vi.mock('~/providers/preference', () => {
	const preference = {
		modelPath: '/models/model.bin',
		noGpu: false,
		gpuDevice: 0,
		unloadTimeoutMinutes: 5,
		diarizeEnabled: false,
		stableTimestampsEnabled: false,
		modelMetadata: null,
		modelOptions: { lang: 'en' },
		autoExport: { enabled: false },
		exportOptions: {},
		saveTranscripts: false,
		soundOnFinish: false,
		focusOnFinish: false,
	}
	return { usePreferenceProvider: () => preference }
})

const segment = (text: string) => ({ start: 0, stop: 100, text })

/** One file running in a fresh queue, with the backend's `transcribe` call still pending. */
async function startOne() {
	tauri.listeners.clear()
	tauri.emitted.length = 0
	tauri.transcribeCalls.length = 0
	const { result } = renderHook(() => useTranscribeQueue())
	await waitFor(() => expect(tauri.listeners.has('transcribe_restart')).toBe(true))
	act(() => result.current.enqueue([{ name: 'a.wav', path: '/media/a.wav' }]))
	await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(1))
	const jobId = result.current.activeId as string
	return { result, jobId }
}

const deliver = (event: string, payload: unknown) => act(() => tauri.listeners.get(event)?.({ payload }))

describe('local punctuation', () => {
	afterEach(() => {
		deleteConfig(CONFIG_KEYS.autoPunctuate)
		vi.restoreAllMocks()
		vi.mocked(punctuate).mockReset()
	})

	it('does not download or run a model until enabled', async () => {
		const { result } = await startOne()
		await act(async () => tauri.finishTranscribe?.({ segments: [segment('你好')] }))
		expect(result.current.jobs[0].segments).toEqual([segment('你好')])
		expect(punctuate).not.toHaveBeenCalled()
	})

	it('finishes, saves and auto-exports the same punctuated text', async () => {
		writeConfig(CONFIG_KEYS.autoPunctuate, true)
		const preference = usePreferenceProvider()
		preference.autoExport.enabled = true
		preference.saveTranscripts = true
		const save = vi.spyOn(store, 'saveTranscript').mockResolvedValue(null)
		const write = vi.spyOn(exporter, 'exportTranscript').mockResolvedValue({ status: 'exported', paths: [], formats: [], folder: '' })
		const segments = [segment('你好，世界。')]
		vi.mocked(punctuate).mockResolvedValue(segments)
		try {
			const { result } = await startOne()
			await act(async () => tauri.finishTranscribe?.({ segments: [segment('你好世界')] }))
			expect(result.current.jobs[0]).toMatchObject({ status: 'done', segments })
			expect(save.mock.calls[0][0].segments).toEqual(segments)
			expect(write.mock.calls[0][0].segments).toEqual(segments)
		} finally {
			preference.autoExport.enabled = false
			preference.saveTranscripts = false
		}
	})

	it('keeps the original on download or inference failure', async () => {
		writeConfig(CONFIG_KEYS.autoPunctuate, true)
		vi.mocked(punctuate).mockRejectedValue(new Error('offline'))
		const { result } = await startOne()
		await act(async () => tauri.finishTranscribe?.({ segments: [segment('你好')] }))
		expect(result.current.jobs[0]).toMatchObject({ status: 'done', segments: [segment('你好')] })
		expect(toast.warning).toHaveBeenCalledWith(expect.any(String), { description: 'offline' })
	})

	it('counts both audio and video exports even when the last write finishes after transcription', async () => {
		tauri.transcribeCalls.length = 0
		const preference = usePreferenceProvider()
		preference.autoExport.enabled = true
		const saved = { status: 'exported' as const, paths: [], formats: [], folder: '/out' }
		let finish!: () => void
		vi.spyOn(exporter, 'exportTranscript')
			.mockResolvedValueOnce(saved)
			.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(saved))))
		try {
			const { result } = renderHook(() => useTranscribeQueue())
			act(() => result.current.enqueue(['a.wav', 'b.mp4'].map((name) => ({ name, path: '/media/' + name }))))
			await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(1))
			await act(async () => tauri.finishTranscribe?.({ segments: [segment('one')] }))
			await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(2))
			await act(async () => tauri.finishTranscribe?.({ segments: [segment('two')] }))
			expect(result.current.batchSummary).toBeNull()
			await act(async () => finish())
			expect(result.current.batchSummary?.exported).toBe(2)
		} finally {
			preference.autoExport.enabled = false
		}
	})

	it('persists a cleanup applied while the original video is still copying', async () => {
		const preference = usePreferenceProvider()
		preference.saveTranscripts = true
		let finish!: (saved: store.SaveTranscriptResult) => void
		vi.spyOn(store, 'saveTranscript').mockImplementation(() => new Promise((resolve) => (finish = resolve)))
		const write = vi.spyOn(store, 'updateTranscriptSegments').mockResolvedValue(true)
		try {
			const { result, jobId } = await startOne()
			await act(async () => tauri.finishTranscribe?.({ segments: [segment('original')] }))
			const cleaned = [segment('Cleaned.')]
			act(() => result.current.setSegments(jobId, cleaned))
			await act(async () => finish({ recordPath: '/record.json', mediaPath: '/media.wav' }))
			expect(write).toHaveBeenCalledWith('/record.json', cleaned)
		} finally {
			preference.saveTranscripts = false
		}
	})

	it('cancels pending inference without committing its late response', async () => {
		writeConfig(CONFIG_KEYS.autoPunctuate, true)
		const { result } = await startOne()
		vi.mocked(punctuate).mockImplementation(async (_, signal) => {
			result.current.cancelCurrent()
			expect(signal?.aborted).toBe(true)
			return [segment('late')]
		})
		await act(async () => tauri.finishTranscribe?.({ segments: [segment('original')] }))
		expect(result.current.jobs[0].segments).toEqual([segment('original')])
	})
})

describe('transcription identity', () => {
	it('names each transcription and cancels only that one', async () => {
		const { result, jobId } = await startOne()
		expect(tauri.transcribeCalls[0].transcriptionId).toBe(jobId)

		act(() => result.current.cancelCurrent())
		expect(tauri.emitted).toEqual([['abort_transcribe', jobId]])
	})

	it('drops the streamed lines when the backend runs the job again, and only for that job', async () => {
		const { result, jobId } = await startOne()
		deliver('new_segment', segment('first try'))
		deliver('transcribe_progress', 40)
		deliver('transcribe_restart', 'another-job')
		expect(result.current.jobs[0].segments).toHaveLength(1)

		deliver('transcribe_restart', jobId)
		expect(result.current.jobs[0]).toMatchObject({ segments: [], progress: 0, stage: 'preparing', status: 'running' })

		deliver('new_segment', segment('on the cpu'))
		await act(async () => tauri.finishTranscribe?.({ segments: [segment('on the cpu')], processing_time_sec: 1 }))
		await waitFor(() => expect(result.current.jobs[0].status).toBe('done'))
		expect(result.current.jobs[0].segments.map((s) => s.text)).toEqual(['on the cpu'])
	})

	it('starting anew while a file runs keeps it running and queues the next behind it (#1477)', async () => {
		const { result, jobId } = await startOne()
		act(() => result.current.reset())
		expect(tauri.emitted).toEqual([])
		expect(result.current.jobs.map((job) => [job.id, job.status])).toEqual([[jobId, 'running']])

		act(() => result.current.enqueue([{ name: 'b.wav', path: '/media/b.wav' }]))
		expect(result.current.jobs.map((job) => job.status)).toEqual(['running', 'queued'])
		expect(tauri.transcribeCalls).toHaveLength(1)
	})
})

describe('project name reconciliation', () => {
	it('keeps reconciling when the live title changes during a slow rename', async () => {
		let liveName = 'Second draft'
		const rename = vi.fn(async (_path: string, name: string) => {
			if (name === 'Second draft') liveName = 'Final title'
			return {
				path: `/projects/${name}/transcript.vibe.json`,
				mediaPath: `/projects/${name}/audio.wav`,
				name,
				createdAt: new Date(0),
			}
		})

		const result = await reconcileProjectName(
			'Original',
			{ recordPath: '/projects/Original/transcript.vibe.json', mediaPath: '/projects/Original/audio.wav' },
			() => liveName,
			rename,
		)

		expect(rename.mock.calls.map(([, name]) => name)).toEqual(['Second draft', 'Final title'])
		expect(result).toEqual({
			recordPath: '/projects/Final title/transcript.vibe.json',
			mediaPath: '/projects/Final title/audio.wav',
		})
	})
})

describe('errors that stop the run', () => {
	const setErrorModal = vi.fn()
	const wrapper = ({ children }: { children: ReactNode }) =>
		createElement(ErrorModalContext.Provider, { value: { state: { open: false }, setState: setErrorModal } }, children)
	const files = ['a', 'b', 'c'].map((name) => ({ name: `${name}.wav`, path: `/media/${name}.wav` }))
	const paths = () => tauri.transcribeCalls.map((call) => (call.options as { path: string }).path)

	async function startThree() {
		tauri.listeners.clear()
		tauri.emitted.length = 0
		tauri.transcribeCalls.length = 0
		tauri.loadModelError = null
		setErrorModal.mockClear()
		vi.mocked(toast.error).mockClear()
		vi.mocked(reportEngineMissing).mockClear()
		const { result } = renderHook(() => useTranscribeQueue(), { wrapper })
		await waitFor(() => expect(tauri.listeners.has('transcribe_restart')).toBe(true))
		act(() => result.current.enqueue(files))
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(1))
		await act(async () => tauri.finishTranscribe?.({ segments: [segment('one')] }))
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(2))
		return result
	}

	it('stops on a full disk with the rest still pending, then continues from the failed file', async () => {
		const result = await startThree()
		await act(async () => tauri.failTranscribe?.({ code: 'disk_full', message: 'No space left on device (os error 28)' }))
		await waitFor(() => expect(result.current.running).toBe(false))

		expect(result.current.jobs.map((job) => job.status)).toEqual(['done', 'error', 'queued'])
		expect(result.current.jobs[1].error).toBe('Not enough disk space')
		expect(result.current.pause).toEqual({ reason: 'disk_full', jobId: result.current.jobs[1].id })
		// One banner for the run: no bug-report modal, no toast per file, and the third file never started.
		expect(setErrorModal).not.toHaveBeenCalled()
		expect(toast.error).not.toHaveBeenCalled()
		expect(tauri.transcribeCalls).toHaveLength(2)
		expect(result.current.batchSummary).toBeNull()

		// A file added while paused waits with the others instead of restarting the run.
		act(() => result.current.enqueue([{ name: 'd.wav', path: '/media/d.wav' }]))
		expect(tauri.transcribeCalls).toHaveLength(2)

		act(() => result.current.resume())
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(3))
		expect(result.current.pause).toBeNull()
		expect(paths()).toEqual(['/media/a.wav', '/media/b.wav', '/media/b.wav'])
		await act(async () => tauri.finishTranscribe?.({ segments: [segment('two')] }))
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(4))
		expect(paths()[3]).toBe('/media/c.wav')
		expect(result.current.jobs.map((job) => job.status)).toEqual(['done', 'done', 'running', 'queued'])
	})

	it('stops with one message when the engine is still busy, not one failure per file', async () => {
		const result = await startThree()
		await act(async () => tauri.failTranscribe?.({ code: 'busy', message: 'server is busy' }))
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.jobs.map((job) => job.status)).toEqual(['done', 'error', 'queued'])
		expect(result.current.pause?.reason).toBe('busy')
		expect(setErrorModal).not.toHaveBeenCalled()
	})

	it('forgets the pause when the user cancels everything', async () => {
		const result = await startThree()
		await act(async () => tauri.failTranscribe?.({ code: 'disk_full', message: '' }))
		await waitFor(() => expect(result.current.pause).not.toBeNull())
		act(() => result.current.cancelAll())
		expect(result.current.pause).toBeNull()
		expect(result.current.jobs.map((job) => job.status)).toEqual(['done', 'error', 'cancelled'])
		// Nothing was running, so nothing is "being cancelled", and the next run starts clean.
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.isAborting).toBe(false)
		act(() => result.current.enqueue([{ name: 'd.wav', path: '/media/d.wav' }]))
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(3))
		await act(async () => tauri.finishTranscribe?.({ segments: [segment('four')] }))
		await waitFor(() => expect(result.current.jobs[result.current.jobs.length - 1]?.status).toBe('done'))
		expect(result.current.isAborting).toBe(false)
	})

	it('keeps the waiting files when a project or a finished recording opens while paused', async () => {
		const result = await startThree()
		await act(async () => tauri.failTranscribe?.({ code: 'disk_full', message: '' }))
		await waitFor(() => expect(result.current.pause).not.toBeNull())
		const record = { version: 1, name: 'Record-standup', sourcePath: '/projects/r/audio.wav', createdAt: '', segments: [] }
		let opened: string | null = null
		act(() => {
			opened = result.current.hydrate(record, '/projects/r/transcript.vibe.json', '/projects/r/audio.wav', 'record')
		})
		expect(opened).not.toBeNull()
		expect(result.current.jobs.map((job) => job.status)).toEqual(['done', 'error', 'queued', 'done'])
		act(() => {
			result.current.hydrate({ ...record, name: 'Older' }, '/projects/o/transcript.vibe.json')
		})
		expect(result.current.jobs.map((job) => job.status)).toEqual(['done', 'error', 'queued', 'done', 'done'])
		// Continue still has its files.
		act(() => result.current.resume())
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(3))
	})

	it('says out of memory plainly and carries on, without the bug-report modal', async () => {
		const result = await startThree()
		await act(async () => tauri.failTranscribe?.({ code: 'out_of_memory', message: 'failed to allocate 3 GiB' }))
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(3))
		expect(result.current.jobs[1]).toMatchObject({
			status: 'error',
			error: 'Not enough memory to load this model. Close other apps or pick a smaller model.',
		})
		expect(toast.error).toHaveBeenCalledTimes(1)
		expect(setErrorModal).not.toHaveBeenCalled()
		expect(result.current.pause).toBeNull()
	})

	it('shows the missing-engine dialog instead of the bug-report modal', async () => {
		const result = await startThree()
		await act(async () => tauri.failTranscribe?.({ code: 'server_binary_missing', message: 'vibe-server was not found' }))
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(reportEngineMissing).toHaveBeenCalledTimes(1)
		expect(setErrorModal).not.toHaveBeenCalled()
		expect(result.current.jobs.map((job) => job.status)).toEqual(['done', 'error', 'error'])
	})

	it('still reports an unexpected failure', async () => {
		const result = await startThree()
		await act(async () => tauri.failTranscribe?.({ code: 'internal_error', message: 'boom' }))
		await waitFor(() => expect(tauri.transcribeCalls).toHaveLength(3))
		expect(setErrorModal).toHaveBeenCalledWith({ log: 'boom', open: true })
		expect(result.current.jobs[1].status).toBe('error')
	})

	it('treats a missing engine at model load the same way', async () => {
		tauri.listeners.clear()
		tauri.transcribeCalls.length = 0
		setErrorModal.mockClear()
		vi.mocked(reportEngineMissing).mockClear()
		tauri.loadModelError = { code: 'server_binary_missing', message: 'vibe-server was not found' }
		const { result } = renderHook(() => useTranscribeQueue(), { wrapper })
		await waitFor(() => expect(tauri.listeners.has('transcribe_restart')).toBe(true))
		act(() => result.current.enqueue(files))
		await waitFor(() => expect(result.current.jobs.every((job) => job.status === 'error')).toBe(true))
		expect(reportEngineMissing).toHaveBeenCalledTimes(1)
		expect(setErrorModal).not.toHaveBeenCalled()
		expect(tauri.transcribeCalls).toHaveLength(0)
		tauri.loadModelError = null
	})
})
