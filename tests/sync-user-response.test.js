import { getSyncedServerUser } from '../utils/sync-user-response.js';

describe('getSyncedServerUser', () => {
  it('reads the user record the sync function returns as data', () => {
    const user = getSyncedServerUser({ status: 'success', isNewUser: false, data: { id: 'abc', email: 'a@b.co' } });
    expect(user).toEqual({ id: 'abc', email: 'a@b.co' });
  });

  it('still reads the old data.currentUser shape', () => {
    expect(getSyncedServerUser({ status: 'success', data: { currentUser: { id: 'abc' } } })).toEqual({ id: 'abc' });
  });

  it('rejects errors and records without an id', () => {
    expect(getSyncedServerUser({ status: 'error', data: { id: 'abc' } })).toBeNull();
    expect(getSyncedServerUser({ status: 'success', data: {} })).toBeNull();
    expect(getSyncedServerUser({ status: 'success' })).toBeNull();
    expect(getSyncedServerUser(null)).toBeNull();
  });
});
