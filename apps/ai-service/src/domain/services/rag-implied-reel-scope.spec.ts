import type { AiChatMessageContext } from '@common/ai/interfaces/chat-memory-context.interface';
import {
  attachReelIdsByTitle,
  needsLegacyReelIds,
  refersToImplicitReel,
  resolveImpliedReelScope,
} from '@ai/domain/services/rag-implied-reel-scope';

const share = (reelId: string, title: string): AiChatMessageContext => ({
  role: 'user',
  content: `[Shared reel] ${title}`,
  createdAt: '2026-12-01T00:00:00.000Z',
  eventType: 'REEL_SHARE',
  reelId,
});
const say = (
  role: 'user' | 'assistant',
  content: string,
  reelId?: string,
): AiChatMessageContext => ({
  role,
  content,
  createdAt: '2026-12-01T00:00:00.000Z',
  eventType: 'TEXT',
  ...(reelId ? { reelId } : {}),
});

const DOCKER = share('docker', 'Docker and chroot jails explained');
const PASTA = share('pasta', 'Creamy carbonara pasta in ten minutes');
const ALL = ['docker', 'pasta', 'sushi'];

describe('resolveImpliedReelScope', () => {
  it('keeps a swipe-reply as the strongest signal', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        replyToReelId: 'sushi',
        message: 'summarise it',
        history: [PASTA],
      }),
    ).toEqual({ reelIds: ['sushi'], reason: 'REPLY' });
  });

  it('uses the Reel just shared when the question points at "the video"', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'what is this video about?',
        history: [PASTA, DOCKER],
      }),
    ).toMatchObject({ reelIds: ['docker'], reason: 'FOCUS' });
  });

  it('follows the conversation to the Reel the bot last answered about', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'what does the speaker say after that?',
        history: [
          DOCKER,
          PASTA,
          say('user', 'summarise the pasta one'),
          say('assistant', 'It is a carbonara recipe.', 'pasta'),
          say('user', 'and the docker one?'),
          say('assistant', 'It covers chroot.', 'docker'),
        ],
      }),
    ).toMatchObject({ reelIds: ['docker'], reason: 'FOCUS' });
  });

  it('treats a timestamp as a pointer at the focused Reel', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'What is on screen at 9:29?',
        history: [PASTA, DOCKER],
      }).reelIds,
    ).toEqual(['docker']);
  });

  it('does not stick to the focus when the question is about something else', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'how long do I boil spaghetti?',
        history: [PASTA, DOCKER],
      }),
    ).toEqual({ reelIds: ALL, reason: 'ALL' });
  });

  it('picks the Reel the message names, ahead of the current focus', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'what does the carbonara pasta one say about eggs?',
        history: [PASTA, DOCKER],
      }),
    ).toMatchObject({ reelIds: ['pasta'], reason: 'NAMED' });
  });

  it('does not guess when the message names two Reels equally', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'compare the docker chroot jails with the carbonara pasta',
        history: [PASTA, DOCKER],
      }).reason,
    ).toBe('ALL');
  });

  it('does not name a Reel from one common word', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'any other pasta recipes?',
        history: [PASTA, DOCKER],
      }).reason,
    ).toBe('ALL');
  });

  it('reads Vietnamese pointers without accents', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'Tóm tắt video này giúp mình',
        history: [DOCKER, PASTA],
      }),
    ).toMatchObject({ reelIds: ['pasta'], reason: 'FOCUS' });
  });

  it('keeps everything when the chat has no history to point at', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'summarise this video',
        history: [],
      }),
    ).toEqual({ reelIds: ALL, reason: 'ALL' });
  });

  it('never picks a Reel that is not accessible in this chat', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ['docker', 'pasta'],
        message: 'summarise this video',
        history: [DOCKER, say('assistant', 'Try this one', 'someone-elses')],
      }).reelIds,
    ).toEqual(['docker']);
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ['docker', 'pasta'],
        message: 'summarise this video',
        history: [share('hidden', 'Secret reel')],
      }).reason,
    ).toBe('ALL');
  });

  it('uses the newest share when the history carries no Reel ids at all', () => {
    const legacy = (title: string): AiChatMessageContext => ({
      role: 'user',
      content: `[Shared reel] ${title}`,
      createdAt: '2026-12-01T00:00:00.000Z',
      eventType: 'REEL_SHARE',
    });

    expect(
      resolveImpliedReelScope({
        // Newest share first, as the content service lists them.
        accessibleReelIds: ['pasta', 'docker', 'sushi'],
        message: 'what is this video about?',
        history: [legacy('Docker basics'), legacy('Creamy carbonara pasta')],
      }),
    ).toEqual({
      reelIds: ['pasta'],
      reason: 'LATEST_SHARE',
      title: 'Creamy carbonara pasta',
    });
  });

  it('does not use the newest-share fallback for a question that points at nothing', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ['pasta', 'docker'],
        message: 'how long do I boil spaghetti?',
        history: [
          {
            role: 'user',
            content: '[Shared reel] Creamy carbonara pasta',
            createdAt: '2026-12-01T00:00:00.000Z',
            eventType: 'REEL_SHARE',
          },
        ],
      }).reason,
    ).toBe('ALL');
  });

  it('reports the title of the Reel it chose', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ALL,
        message: 'what is this video about?',
        history: [PASTA, DOCKER],
      }).title,
    ).toBe('Docker and chroot jails explained');
  });

  it('leaves a single shared Reel alone', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ['docker'],
        message: 'summarise this video',
        history: [DOCKER],
      }),
    ).toEqual({ reelIds: ['docker'], reason: 'ALL' });
  });

  it('never invents access when nothing is shared', () => {
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: [],
        replyToReelId: 'docker',
        message: 'summarise this video',
        history: [DOCKER],
      }),
    ).toEqual({ reelIds: [], reason: 'ALL' });
  });
});

describe('refersToImplicitReel', () => {
  it.each([
    'what is this video about',
    'summarise it',
    'what does the speaker say',
    'the one I just sent',
    'chapter 3',
    'reel này nói gì',
  ])('is true for "%s"', (message) => {
    expect(refersToImplicitReel(message)).toBe(true);
  });

  it.each([
    'how do I make carbonara',
    'recommend me a reel about cats',
    'hello there',
  ])('is false for "%s"', (message) => {
    expect(refersToImplicitReel(message)).toBe(false);
  });
});

describe('legacy history without Reel ids', () => {
  const noId = (content: string, role: 'user' | 'assistant' = 'user') =>
    ({
      role,
      content,
      createdAt: '2026-12-01T00:00:00.000Z',
      eventType:
        role === 'user' && content.startsWith('[Shared')
          ? 'REEL_SHARE'
          : 'TEXT',
    }) as AiChatMessageContext;
  const titles = {
    docker: 'Docker and chroot jails explained',
    pasta: 'Creamy carbonara pasta in ten minutes',
  };

  it('is detected only when a share or answer note is there and no line has an id', () => {
    expect(needsLegacyReelIds([noId('[Shared reel] Docker')])).toBe(true);
    expect(needsLegacyReelIds([noId('hello')])).toBe(false);
    expect(needsLegacyReelIds([DOCKER])).toBe(false);
  });

  it('puts ids back on share lines and answer notes by title', () => {
    const out = attachReelIdsByTitle(
      [
        noId('[Shared reel] Docker and chroot jails explained'),
        noId('[Shared reel] Creamy carbonara pasta in ten minutes'),
        noId(
          'Re: “Docker and chroot jails explained”\n\nIt covers chroot.',
          'assistant',
        ),
        noId('thanks'),
      ],
      titles,
    );

    expect(out.map((entry) => entry.reelId)).toEqual([
      'docker',
      'pasta',
      'docker',
      undefined,
    ]);
  });

  it('matches a shortened note and never guesses between two Reels with one title', () => {
    expect(
      attachReelIdsByTitle(
        [noId('Re: “Docker and chroot jails…”\n\nx', 'assistant')],
        titles,
      )[0].reelId,
    ).toBe('docker');
    expect(
      attachReelIdsByTitle([noId('[Shared reel] Episode 5')], {
        a: 'Episode 5',
        b: 'Episode 5',
      })[0].reelId,
    ).toBeUndefined();
  });

  it('lets naming and "the one we were on" work again once ids are back', () => {
    const history = attachReelIdsByTitle(
      [
        noId('[Shared reel] Docker and chroot jails explained'),
        noId('[Shared reel] Creamy carbonara pasta in ten minutes'),
        noId(
          'Re: “Docker and chroot jails explained”\n\nIt covers chroot.',
          'assistant',
        ),
      ],
      titles,
    );

    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ['pasta', 'docker'],
        message: 'what does the speaker say after that?',
        history,
      }),
    ).toMatchObject({ reelIds: ['docker'], reason: 'FOCUS' });
    expect(
      resolveImpliedReelScope({
        accessibleReelIds: ['pasta', 'docker'],
        message: 'what does the carbonara pasta video say about eggs?',
        history,
      }),
    ).toMatchObject({ reelIds: ['pasta'], reason: 'NAMED' });
  });
});
