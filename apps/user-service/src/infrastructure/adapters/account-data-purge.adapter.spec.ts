import { PURGE_ACCOUNT_DATA_PATTERN } from '@common/user/interfaces/purge-account-data.types';
import { type Observable, of, throwError } from 'rxjs';
import { AccountDataPurgeAdapter } from './account-data-purge.adapter';

describe('AccountDataPurgeAdapter', () => {
  const client = (result: () => Observable<unknown>) => ({
    send: jest.fn().mockImplementation(result),
  });

  it('asks every service and reports which ones failed', async () => {
    const content = client(() => of({ reels: 2 }));
    const ai = client(() => of({ userMemories: 4 }));
    const notification = client(() =>
      throwError(() => ({ statusCode: 500, message: 'db down' })),
    );
    const friend = client(() => of({ friendships: 1 }));
    const adapter = new AccountDataPurgeAdapter(
      content as never,
      ai as never,
      notification as never,
      friend as never,
    );

    await expect(adapter.purge('user-1')).resolves.toEqual({
      purged: {
        content: { reels: 2 },
        ai: { userMemories: 4 },
        friend: { friendships: 1 },
      },
      failed: { notification: 'db down' },
    });
    for (const target of [content, ai, notification, friend]) {
      expect(target.send).toHaveBeenCalledWith(PURGE_ACCOUNT_DATA_PATTERN, {
        userId: 'user-1',
      });
    }
  });
});
