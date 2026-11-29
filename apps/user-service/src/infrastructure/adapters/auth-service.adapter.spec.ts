import { NEVER, throwError } from 'rxjs';
import { AuthServiceAdapter } from './auth-service.adapter';

describe('AuthServiceAdapter.invalidateCachedUser', () => {
  afterEach(() => jest.useRealTimers());

  it('does not fail the caller when auth-service errors', async () => {
    const send = jest.fn(() => throwError(() => new Error('no consumer')));
    const adapter = new AuthServiceAdapter({ send } as never);
    await expect(adapter.invalidateCachedUser('u1')).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledWith('auth.invalidate_cached_user', {
      userId: 'u1',
    });
  });

  it('gives up after a short timeout when auth-service does not answer', async () => {
    jest.useFakeTimers();
    const adapter = new AuthServiceAdapter({ send: () => NEVER } as never);
    const pending = adapter.invalidateCachedUser('u1');
    jest.advanceTimersByTime(3000);
    await expect(pending).resolves.toBeUndefined();
  });
});
