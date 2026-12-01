/**
 * Reads the user record from a syncUserByEmailReviews response.
 * The function returns the record as `data`; very old versions nested it under `data.currentUser`.
 * @param {unknown} response - Parsed JSON body
 * @returns {{ id: string } | null}
 */
export function getSyncedServerUser(response) {
  if (!response || response.status !== 'success' || !response.data) return null;
  const user = response.data.currentUser || response.data;
  return user && typeof user.id === 'string' && user.id ? user : null;
}
