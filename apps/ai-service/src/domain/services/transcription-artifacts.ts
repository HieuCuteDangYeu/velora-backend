// Whisper invents a few stock phrases when it hears music or silence, and
// sometimes loops on one word. Neither was spoken, so neither belongs in the
// transcript that gets chunked, embedded and quoted back to users.
//
// Only the credit lines seen in practice are listed. Quality scores from the
// model (no_speech_prob, avg_logprob) were checked and cannot be used instead:
// no_speech_prob is 0 for these segments and avg_logprob is just as low for
// genuine traditional-Chinese speech as for the invented text.
const CHINESE_CREDIT =
  /(?:请不吝|請不吝|请|請)?[点點][赞贊][订訂][阅閱][转轉][发發](?:[订訂][阅閱][转轉][发發])*(?:打[赏賞])?(?:支持)?(?:明[镜鏡])?(?:[与與][点點]{1,2})?(?:栏目|欄目)?|打[赏賞]支持明[镜鏡](?:[与與][点點]{1,2})?(?:栏目|欄目)?/u;
// "Hãy subscribe cho kênh Ghiền Mì Gõ để không bỏ lỡ những video hấp dẫn":
// 8 of 311 indexed reels had it (2026-11-28), at the end of a reel or as its
// whole transcript, once with another channel name, so the name is free.
// Spaces are optional because word items are joined without them.
const VIETNAMESE_CREDIT =
  /(?:hãy\s*)?(?:subs?c?ribe|đăng\s*k[ýí])\s*(?:cho\s*)?kênh\s*\S[^.!?]{0,40}?\s*để\s*không\s*bỏ\s*lỡ\s*những\s*video\s*hấp\s*dẫn[.!]?/u;
const CREDIT_PHRASE = new RegExp(
  `${CHINESE_CREDIT.source}|${VIETNAMESE_CREDIT.source}`,
  'giu',
);

const MIN_LOOP_RUN = 8;

// Sign-offs that creators also really say, so the words alone prove nothing.
// Whisper's invented ones are stretched over silence or music: on 311 indexed
// reels (2026-11-30) the two invented ones each had a word lasting 14-19 s,
// and the normally spoken ones never more than 0.74 s.
const SIGN_OFFS = [
  'cảm ơn các bạn đã theo dõi',
  'cảm ơn các bạn đã xem',
  'cảm ơn các bạn đã lắng nghe',
  'hẹn gặp lại các bạn',
  'đăng ký kênh',
  'thank you for watching',
  'thanks for watching',
  'thank you so much for watching',
  'see you next time',
  'see you in the next video',
  'please subscribe',
].map((phrase) => phrase.split(' '));
const STRETCHED_WORD_SECONDS = 3;

export interface TimedTranscriptItem {
  start: number;
  end: number;
  text: string;
  id?: number;
}

export function stripTranscriptionArtifactsFromText(text: string): string {
  const words = text
    .replace(CREDIT_PHRASE, ' ')
    .split(/\s+/u)
    .filter(Boolean)
    .map((word) => ({ start: 0, end: 0, text: word }));
  // The saved transcript is built from this text, so loops go here too.
  return collapseLoops(words)
    .map((word) => word.text)
    .join(' ');
}

const normalizeWord = (word: string): string =>
  word
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

function findPhrase(words: string[], phrase: string[]): number[] {
  const starts: number[] = [];
  for (let i = 0; i + phrase.length <= words.length; i += 1) {
    if (phrase.every((word, k) => words[i + k] === word)) starts.push(i);
  }
  return starts;
}

/**
 * Drops a stock sign-off whose word timings are impossible, from the word
 * items and from the same place in the plain text. Needs one item per word:
 * a whole segment normally lasts longer than the limit.
 */
export function removeStretchedSignOffs<T extends TimedTranscriptItem>(
  words: T[],
  text: string,
): { words: T[]; text: string } {
  const spoken = words.map((item) => normalizeWord(item.text));
  const tokens = text.split(/\s+/u).filter(Boolean);
  const written = tokens.map(normalizeWord);
  const droppedWords = new Set<number>();
  const droppedTokens = new Set<number>();

  for (const phrase of SIGN_OFFS) {
    const inWords = findPhrase(spoken, phrase);
    const stretched = inWords.map((start) =>
      words
        .slice(start, start + phrase.length)
        .some((item) => item.end - item.start >= STRETCHED_WORD_SECONDS),
    );
    if (!stretched.includes(true)) continue;

    const inText = findPhrase(written, phrase);
    // The text carries no timing, so its occurrences are matched by order. When
    // the counts differ, it is only safe if every spoken one was invented.
    const sameCount = inText.length === inWords.length;
    const allStretched = !stretched.includes(false);
    inText.forEach((start, n) => {
      if (sameCount ? stretched[n] : allStretched) {
        phrase.forEach((_, k) => droppedTokens.add(start + k));
      }
    });
    inWords.forEach((start, n) => {
      if (stretched[n]) {
        phrase.forEach((_, k) => droppedWords.add(start + k));
      }
    });
  }

  return {
    words: words.filter((_, i) => !droppedWords.has(i)),
    text: tokens.filter((_, i) => !droppedTokens.has(i)).join(' '),
  };
}

// Removes the stock credit phrase character by character, so an item that
// holds real speech next to the phrase keeps the real speech and its timing.
function removeCreditPhrase<T extends TimedTranscriptItem>(items: T[]): T[] {
  const joined = items.map((item) => item.text).join('');
  const removed = new Array<boolean>(joined.length).fill(false);
  for (const match of joined.matchAll(CREDIT_PHRASE)) {
    const from = match.index ?? 0;
    for (let i = from; i < from + match[0].length; i += 1) removed[i] = true;
  }
  if (!removed.includes(true)) return items;

  const kept: T[] = [];
  let offset = 0;
  for (const item of items) {
    const text = Array.from(item.text)
      .map((char, i) => (removed[offset + i] ? '' : char))
      .join('')
      .trim();
    offset += item.text.length;
    if (text) kept.push({ ...item, text });
  }
  return kept;
}

// A run of the same token repeated eight or more times back to back is a decoding loop (shorter runs are stutters and emphasis). Keep one.
function collapseLoops<T extends TimedTranscriptItem>(items: T[]): T[] {
  const kept: T[] = [];
  for (let i = 0; i < items.length; ) {
    let end = i + 1;
    while (end < items.length && items[end].text === items[i].text) end += 1;
    if (end - i >= MIN_LOOP_RUN) {
      kept.push({ ...items[i], end: items[end - 1].end });
    } else {
      kept.push(...items.slice(i, end));
    }
    i = end;
  }
  return kept;
}

export function removeTranscriptionArtifacts<T extends TimedTranscriptItem>(
  items: T[],
): T[] {
  return collapseLoops(removeCreditPhrase(items)).map((item, index) => ({
    ...item,
    id: index,
  }));
}
