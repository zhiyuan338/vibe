import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Copy, TextQuote, WandSparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Spinner } from '~/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { cleanSegments } from '~/lib/ai/cleanup'
import type { AiConnection } from '~/lib/ai/config'
import { punctuate } from '~/lib/punctuation'
import { asText, type Segment } from '~/lib/transcript'
import { m } from '~/paraglide/messages.js'
import type { Job } from '../hooks/queue-types'

/** Never send a transcript to a default cloud endpoint before the user sets up the connection. */
function cleanupHost(connection: AiConnection): string | null {
	if (!connection.model.trim()) return null
	if (connection.platform === 'claude') return connection.claudeApiKey.trim() ? 'api.anthropic.com' : null
	const base = connection.platform === 'ollama' ? connection.ollamaBaseUrl : connection.openaiBaseUrl || 'https://api.openai.com/v1'
	try {
		const url = new URL(base)
		if (!['http:', 'https:'].includes(url.protocol)) return null
		if (url.hostname === 'api.openai.com' && !connection.openaiApiKey.trim()) return null
		return url.host
	} catch {
		return null
	}
}

interface Review {
	title: string
	description: string
	source: Segment[]
	result?: Segment[]
}

interface Props {
	job: Job
	connection: AiConnection
	onApply: (jobId: string, segments: Segment[]) => void
}

/** Mounted once per selected job. Switching projects or closing the dialog cancels pending work. */
export default function TranscriptCleanup({ job, connection, onApply }: Props) {
	const [review, setReview] = useState<Review | null>(null)
	const request = useRef<AbortController | null>(null)
	useEffect(() => () => request.current?.abort(), [])

	const host = cleanupHost(connection)
	const aiInfo = host ? m.aiCleanupInfo({ host, model: connection.model }) : m.openAiSettings()
	const stale = review && review.source !== job.segments
	const preview = review?.result && asText(review.result, m.speakerPrefix(), job.speakerNames)

	function close() {
		request.current?.abort()
		request.current = null
		setReview(null)
	}

	async function run(task: 'punctuation' | 'cleanup') {
		if (request.current) return
		const local = task === 'punctuation'
		if (!local && !host) {
			window.dispatchEvent(new CustomEvent('vibe:open-settings', { detail: { scrollTo: 'ai' } }))
			return
		}
		const controller = new AbortController()
		request.current = controller
		const pending = {
			title: local ? m.localPunctuate() : m.aiCleanup(),
			description: local ? m.localPunctuateInfo() : aiInfo,
			source: job.segments,
		}
		setReview(pending)
		try {
			const result = local ? await punctuate(job.segments, controller.signal) : await cleanSegments(job.segments, connection, controller.signal)
			if (!controller.signal.aborted) setReview({ ...pending, result })
		} catch (error) {
			if (controller.signal.aborted) return
			close()
			toast.error(pending.title, { description: String(error) })
		}
	}

	async function copy(text: string) {
		try {
			await writeText(text)
			toast.success(m.exportCopied())
		} catch (error) {
			toast.error(m.error(), { description: String(error) })
		}
	}

	return (
		<>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button variant="ghost" size="sm" className="rounded-full px-2 text-[13px] font-medium" onClick={() => void run('punctuation')}>
						<TextQuote className="hidden @xl:block" />
						{m.localPunctuate()}
					</Button>
				</TooltipTrigger>
				<TooltipContent>{m.localPunctuateInfo()}</TooltipContent>
			</Tooltip>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="ghost"
						size="sm"
						className="rounded-xl px-2 text-[13px] font-medium"
						aria-label={`${m.aiCleanup()} · ${aiInfo}`}
						onClick={() => void run('cleanup')}>
						<WandSparkles />
						<span className="flex flex-col items-start leading-4">
							{m.aiCleanup()}
							<span dir="auto" className="max-w-36 truncate text-[11px] font-normal text-muted-foreground">
								{host ?? m.openAiSettings()}
							</span>
						</span>
					</Button>
				</TooltipTrigger>
				<TooltipContent>{aiInfo}</TooltipContent>
			</Tooltip>
			<Dialog open={Boolean(review)} onOpenChange={(open) => !open && close()}>
				<DialogContent className="max-w-3xl">
					<DialogHeader>
						<DialogTitle>{review?.title}</DialogTitle>
						<DialogDescription className="break-words">{review?.description}</DialogDescription>
					</DialogHeader>
					{review?.result ? (
						<>
							<div className="grid min-w-0 grid-cols-2 gap-3 text-sm">
								{[
									{ label: m.linesOriginal(), text: asText(review.source, m.speakerPrefix(), job.speakerNames) },
									{ label: m.exportPreview(), text: preview },
								].map(({ label, text }) => (
									<div key={label} className="min-w-0">
										<h3 className="mb-2 font-medium">{label}</h3>
										<div
											dir="auto"
											className="max-h-[45vh] overflow-y-auto rounded-lg border border-border p-3 whitespace-pre-wrap break-words select-text">
											{text}
										</div>
									</div>
								))}
							</div>
							<p className="text-sm text-muted-foreground">{stale ? m.transcriptStale() : m.transcriptReview()}</p>
						</>
					) : (
						<div role="status" className="flex items-center gap-2 text-sm">
							<Spinner />
							{m.loading()}
						</div>
					)}
					<DialogFooter>
						<Button variant="ghost" size="sm" onClick={close}>
							{m.cancel()}
						</Button>
						{preview && (
							<Button variant="outline" size="sm" onClick={() => void copy(preview)}>
								<Copy />
								{m.copy()}
							</Button>
						)}
						{review?.result && (
							<Button
								size="sm"
								disabled={Boolean(stale)}
								onClick={() => {
									if (!stale && review.result) onApply(job.id, review.result)
									close()
								}}>
								{m.transcriptApply()}
							</Button>
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	)
}
