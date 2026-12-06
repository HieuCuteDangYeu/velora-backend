import { of, throwError } from 'rxjs';
import { ContentServiceAdapter } from './content-service.adapter';

describe('ContentServiceAdapter recommended reel playback', () => {
  const reel = {
    id: 'reel-1',
    userId: 'user-1',
    mediaKey: 'reels/user-1/upload.mp4',
    status: 'COMPLETED',
    visibility: 'public',
    createdAt: '2026-12-04T00:00:00.000Z',
  };

  const adapterReturning = (raw: object) =>
    new ContentServiceAdapter(
      { send: () => of([raw]) } as never,
      { get: () => 'https://cdn.example.com/' } as never,
    );

  const search = async (raw: object) =>
    (
      await adapterReturning(raw).searchPublicReels({
        query: 'docker',
        viewerId: 'viewer-1',
        limit: 3,
      })
    )[0];

  it('streams from the published HLS master, not a path guessed from the upload', async () => {
    const result = await search({
      ...reel,
      hlsMasterKey: 'reels/user-1/upload/attempt-2/master.m3u8',
    });

    expect(result.streamUrl).toBe(
      'https://cdn.example.com/reels/user-1/upload/attempt-2/master.m3u8',
    );
  });

  it('offers no stream URL when nothing has been published', async () => {
    const result = await search({ ...reel, hlsMasterKey: null });

    expect(result.streamUrl).toBeUndefined();
  });
});

describe('ContentServiceAdapter reel titles', () => {
  const adapter = (send: jest.Mock) =>
    new ContentServiceAdapter({ send } as never, { get: () => '' } as never);

  it('asks content-service for the titles of the Reels shared in the chat', async () => {
    const send = jest
      .fn()
      .mockReturnValue(of({ reelIds: ['a'], titles: { a: 'Docker basics' } }));

    await expect(
      adapter(send).resolveReelContextTitles({
        userId: 'u',
        conversationId: 'c',
      }),
    ).resolves.toEqual({ a: 'Docker basics' });
    expect(send).toHaveBeenCalledWith('content.resolve_reel_context_access', {
      userId: 'u',
      conversationId: 'c',
      includeTitles: true,
    });
  });

  it('continues without titles when content-service has none or fails', async () => {
    const input = { userId: 'u', conversationId: 'c' };

    await expect(
      adapter(
        jest.fn().mockReturnValue(of({ reelIds: ['a'] })),
      ).resolveReelContextTitles(input),
    ).resolves.toEqual({});
    await expect(
      adapter(
        jest.fn().mockReturnValue(throwError(() => new Error('down'))),
      ).resolveReelContextTitles(input),
    ).resolves.toEqual({});
  });
});
