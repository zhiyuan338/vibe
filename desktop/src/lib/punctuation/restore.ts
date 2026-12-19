import type { Segment, Word } from '../transcript'

// CT-Transformer zh-en vocab272727 predicts a class *after* each token. Its first
// two classes are <unk> and no punctuation. Never render the model's vocabulary.
const CHINESE = ['', '', '，', '。', '？', '、']
const ENGLISH = ['', '', ',', '.', '?', ',']
const HAN = /\p{Script=Han}/u
const UNSUPPORTED_SCRIPT = /(?![\p{Script=Han}\p{Script=Latin}])\p{L}/u
// One Han character or one Latin word/number. Keep names, contractions, times
// and decimals intact even when the whole token is unknown to the model.
const TOKEN = /\p{Script=Han}\p{M}*|[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{M}\p{N}]*(?:['’._@/:-][\p{Script=Latin}\p{M}\p{N}]+|,\p{N}+)*/gu
const PAUSE_CS = 200
const WINDOW = 128
const CONTEXT = 32

interface Token {
	id: number
	segment: number
	end: number
	chinese: boolean
	blocked: boolean
}

type Predict = (ids: number[]) => Promise<number[]>
type Insertions = Map<number, string>

/** Existing marks, even at the start of the next segment, own that boundary. */
function appendTokens(tokens: Token[], text: string, segment: number, vocab: Map<string, number>) {
	const chinese = HAN.test(text)
	let cursor = 0
	for (const match of text.matchAll(TOKEN)) {
		const start = match.index!
		if (tokens.length && text.slice(cursor, start).trim()) tokens[tokens.length - 1].blocked = true
		const word = match[0].toLowerCase().replace(/’/g, "'")
		const id = vocab.get(word) ?? vocab.get('<unk>')
		if (id === undefined) throw new Error('Punctuation vocabulary is missing <unk>')
		cursor = start + match[0].length
		tokens.push({ id, segment, end: cursor, chinese, blocked: false })
	}
	if (tokens.length && text.slice(cursor).trim()) tokens[tokens.length - 1].blocked = true
}

async function punctuateTurn(tokens: Token[], predict: Predict, edits: Insertions[]) {
	// Overlap both sides for context, committing only the middle of each window.
	// A model's tendency to end a sentence at its input edge must not leak through.
	for (let start = 0; start < tokens.length; start += WINDOW) {
		const end = Math.min(start + WINDOW, tokens.length)
		const left = Math.max(0, start - CONTEXT)
		const ids = tokens.slice(left, end + CONTEXT).map((t) => t.id)
		const labels = await predict(ids)
		if (labels.length !== ids.length || labels.some((n) => !Number.isInteger(n) || n < 0 || n >= CHINESE.length)) {
			throw new Error('Invalid punctuation predictions')
		}
		for (let i = start; i < end; i++) {
			const token = tokens[i]
			if (token.blocked) continue
			const marks = token.chinese ? CHINESE : ENGLISH
			const label = labels[i - left]
			// A turn ends at a speaker change, long pause or EOF, never at an ASR cut.
			const mark = i === tokens.length - 1 && label !== 4 ? marks[3] : marks[label]
			if (mark) edits[token.segment].set(token.end, mark)
		}
	}
}

/** Word timings may differ in whitespace. Keep them only if the words still spell the line. */
function editWords(text: string, words: Word[], edits: Insertions): Word[] | undefined {
	const result: Word[] = []
	let offset = 0
	for (const word of words) {
		let updated = ''
		for (const char of word.text) {
			updated += char
			if (/\s/.test(char)) continue
			while (offset < text.length && /\s/.test(text[offset])) offset++
			if (!text.startsWith(char, offset)) return undefined
			offset += char.length
			updated += edits.get(offset) ?? ''
		}
		result.push({ ...word, text: updated })
	}
	return text.slice(offset).trim() ? undefined : result
}

function applyEdits(segment: Segment, edits: Insertions): Segment {
	if (!edits.size) return segment
	let text = ''
	let cursor = 0
	for (const [end, mark] of edits) {
		text += segment.text.slice(cursor, end) + mark
		cursor = end
	}
	const updated = { ...segment, text: text + segment.text.slice(cursor) }
	if (segment.words) {
		const words = editWords(segment.text, segment.words, edits)
		if (words) updated.words = words
		else delete updated.words
	}
	return updated
}

/** Inference only chooses insertion points. All source characters and segment boundaries survive unchanged. */
export async function restorePunctuation(segments: Segment[], vocab: Map<string, number>, predict: Predict): Promise<Segment[]> {
	const edits = segments.map(() => new Map<number, string>())
	const tokens: Token[] = []
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i]
		const previous = segments[i - 1]
		const unsupported = UNSUPPORTED_SCRIPT.test(segment.text)
		if (previous && (unsupported || previous.speaker !== segment.speaker || segment.start - previous.stop >= PAUSE_CS)) {
			await punctuateTurn(tokens, predict, edits)
			tokens.length = 0
		}
		if (!unsupported) appendTokens(tokens, segment.text, i, vocab)
	}
	await punctuateTurn(tokens, predict, edits)
	return segments.map((segment, i) => applyEdits(segment, edits[i]))
}
