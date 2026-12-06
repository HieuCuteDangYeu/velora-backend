import type { AiChatMessageContext } from '@common/ai/interfaces/chat-memory-context.interface';
import {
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
    ).toEqual({ reelIds: ['docker'], reason: 'FOCUS' });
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
    ).toEqual({ reelIds: ['docker'], reason: 'FOCUS' });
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
    ).toEqual({ reelIds: ['pasta'], reason: 'NAMED' });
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
    ).toEqual({ reelIds: ['pasta'], reason: 'FOCUS' });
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
