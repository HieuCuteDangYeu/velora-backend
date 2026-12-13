import { ConfigService } from '@nestjs/config';
import { CloudflareTranscriptionAdapter } from './cloudflare-transcription.adapter';

const settings: Record<string, string> = {
  CLOUDFLARE_ACCOUNT_ID: 'acct',
  CLOUDFLARE_API_TOKEN: 'token-1',
  AI_TRANSCRIPTION_MODEL: '@cf/openai/whisper-large-v3-turbo',
  AI_TRANSCRIPTION_VERSION: 'cf-test-v1',
  AI_TRANSCRIPTION_TIMEOUT_MS: '1000',
};

const adapter = (extra: Record<string, string> = {}) => {
  const values = { ...settings, ...extra };
  return new CloudflareTranscriptionAdapter({
    getOrThrow: (key: string) => {
      if (values[key] === undefined) throw new Error(`missing ${key}`);
      return values[key];
    },
    get: (key: string) => values[key],
  } as unknown as ConfigService);
};

const reply = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: () =>
      Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  }) as Response;

describe('CloudflareTranscriptionAdapter', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('posts base64 audio to the model endpoint with the token and only the options that are set', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(reply({ success: true, result: { text: 'hi' } }));
    await adapter({
      AI_TRANSCRIPTION_LANGUAGE: 'vi',
      AI_TRANSCRIPTION_VAD_FILTER: 'true',
      AI_TRANSCRIPTION_CONDITION_ON_PREVIOUS_TEXT: 'false',
      AI_TRANSCRIPTION_HALLUCINATION_SILENCE_THRESHOLD: '2',
    }).transcribeAudio(Buffer.from('audio'), { initialPrompt: ' context ' });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/openai/whisper-large-v3-turbo',
    );
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer token-1',
    );
    expect(JSON.parse(init.body as string)).toEqual({
      audio: Buffer.from('audio').toString('base64'),
      task: 'transcribe',
      language: 'vi',
      initial_prompt: 'context',
      vad_filter: true,
      condition_on_previous_text: false,
      hallucination_silence_threshold: 2,
    });
  });

  it('sends no optional decoding fields when none are configured', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(reply({ success: true, result: { text: 'hi' } }));
    await adapter().transcribeAudio(Buffer.from('a'));
    const body = JSON.parse(
      (fetchMock.mock.calls[0]?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['audio', 'task']);
  });

  it('flattens word times from every segment and reports provider, model, version and language', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      reply({
        success: true,
        result: {
          text: 'hello world again',
          transcription_info: { language: 'EN' },
          segments: [
            {
              start: 0,
              end: 1,
              text: 'hello world',
              words: [
                { word: ' hello', start: 0.1, end: 0.35 },
                { word: ' world', start: 0.55, end: 0.9 },
              ],
            },
            {
              start: 1,
              end: 2,
              text: 'again',
              words: [{ word: ' again', start: 1.1, end: 1.5 }],
            },
          ],
        },
      }),
    );
    const result = await adapter().transcribeAudio(Buffer.from('a'));
    expect(result.segments).toEqual([
      { id: 0, start: 0.1, end: 0.35, text: 'hello' },
      { id: 1, start: 0.55, end: 0.9, text: 'world' },
      { id: 2, start: 1.1, end: 1.5, text: 'again' },
    ]);
    expect(result).toMatchObject({
      text: 'hello world again',
      detectedLanguage: 'en',
      provider: 'cloudflare',
      model: '@cf/openai/whisper-large-v3-turbo',
      version: 'cf-test-v1',
      wordCount: 3,
    });
  });

  it('joins tokens that carry no leading space onto the previous word', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      reply({
        success: true,
        result: {
          text: 'twenty-one years at example.com for 1,200 dollars',
          transcription_info: { language: 'en' },
          segments: [
            {
              start: 0,
              end: 3,
              text: 'twenty-one years at example.com for 1,200 dollars',
              words: [
                { word: ' twenty', start: 0, end: 0.4 },
                { word: '-one', start: 0.4, end: 0.6 },
                { word: ' years', start: 0.6, end: 1 },
                { word: ' at', start: 1, end: 1.2 },
                { word: ' example', start: 1.2, end: 1.7 },
                { word: '.com', start: 1.7, end: 2 },
                { word: ' for', start: 2, end: 2.2 },
                { word: ' 1', start: 2.2, end: 2.4 },
                { word: ',200', start: 2.4, end: 2.7 },
                { word: ' dollars', start: 2.7, end: 3 },
              ],
            },
          ],
        },
      }),
    );
    const result = await adapter().transcribeAudio(Buffer.from('a'));
    expect(result.segments?.map((item) => item.text)).toEqual([
      'twenty-one',
      'years',
      'at',
      'example.com',
      'for',
      '1,200',
      'dollars',
    ]);
    expect(result.segments?.[0]).toMatchObject({ start: 0, end: 0.6 });
    expect(result.segments?.map((item) => item.id)).toEqual([
      0, 1, 2, 3, 4, 5, 6,
    ]);
  });

  it('never joins the first word of a segment onto the previous segment', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      reply({
        success: true,
        result: {
          text: 'one two',
          transcription_info: { language: 'en' },
          segments: [
            {
              start: 0,
              end: 1,
              text: 'one',
              words: [{ word: ' one', start: 0, end: 1 }],
            },
            {
              start: 1,
              end: 2,
              text: 'two',
              words: [{ word: 'two', start: 1, end: 2 }],
            },
          ],
        },
      }),
    );
    const result = await adapter().transcribeAudio(Buffer.from('a'));
    expect(result.segments?.map((item) => item.text)).toEqual(['one', 'two']);
  });

  it('keeps one entry per token for languages written without spaces', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      reply({
        success: true,
        result: {
          text: '你好世界',
          transcription_info: { language: 'zh' },
          segments: [
            {
              start: 0,
              end: 2,
              text: '你好世界',
              words: [
                { word: '你好', start: 0, end: 1 },
                { word: '世界', start: 1, end: 2 },
              ],
            },
          ],
        },
      }),
    );
    const result = await adapter().transcribeAudio(Buffer.from('a'));
    expect(result.segments?.map((item) => item.text)).toEqual(['你好', '世界']);
  });

  it('falls back to coarse segments when the response has no word times', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      reply({
        success: true,
        result: {
          text: 'hello world',
          segments: [{ start: 0, end: 2, text: ' hello world ' }],
        },
      }),
    );
    const result = await adapter().transcribeAudio(Buffer.from('a'));
    expect(result.segments).toEqual([
      { id: 0, start: 0, end: 2, text: 'hello world' },
    ]);
  });

  it('returns the text without segments when nothing is timed', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        reply({ success: true, result: { text: 'just text' } }),
      );
    const result = await adapter().transcribeAudio(Buffer.from('a'));
    expect(result.text).toBe('just text');
    expect(result.segments).toBeUndefined();
  });

  it('includes the status and body of an HTTP error', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(reply('rate limited', 429));
    await expect(adapter().transcribeAudio(Buffer.from('a'))).rejects.toThrow(
      'Cloudflare transcription failed with status 429: rate limited',
    );
  });

  it('reports the error messages of an unsuccessful response', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        reply({ success: false, errors: [{ message: 'audio too large' }] }),
      );
    await expect(adapter().transcribeAudio(Buffer.from('a'))).rejects.toThrow(
      'Cloudflare transcription failed: audio too large',
    );
  });

  it('rejects a body that is not JSON', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(reply('<html>bad gateway</html>'));
    await expect(adapter().transcribeAudio(Buffer.from('a'))).rejects.toThrow(
      'returned invalid JSON',
    );
  });

  it('adds the network cause to an opaque "fetch failed"', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
      }),
    );
    await expect(adapter().transcribeAudio(Buffer.from('a'))).rejects.toThrow(
      'fetch failed: UND_ERR_CONNECT_TIMEOUT',
    );
  });

  it('aborts and reports a timeout', async () => {
    jest.useFakeTimers();
    jest.spyOn(global, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          (init?.signal as AbortSignal).addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    const run = expect(
      adapter().transcribeAudio(Buffer.from('a')),
    ).rejects.toThrow('timed out after 1000ms');
    await jest.advanceTimersByTimeAsync(1000);
    await run;
  });

  it('needs the account id and token', () => {
    expect(() => adapter({ CLOUDFLARE_API_TOKEN: undefined as never })).toThrow(
      'missing CLOUDFLARE_API_TOKEN',
    );
  });
});
