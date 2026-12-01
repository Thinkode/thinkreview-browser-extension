import { gitLabPatchUrl, isGitLabMRPath } from '../utils/gitlab-mr-url.js';

describe('isGitLabMRPath', () => {
  it('accepts a single merge request on any tab, in both URL layouts', () => {
    expect(isGitLabMRPath('/group/repo/-/merge_requests/12')).toBe(true);
    expect(isGitLabMRPath('/group/sub/repo/-/merge_requests/12/diffs')).toBe(true);
    expect(isGitLabMRPath('/group/repo/merge_requests/12/commits')).toBe(true);
  });

  it('rejects the merge request list, new merge requests and other pages', () => {
    expect(isGitLabMRPath('/group/repo/-/merge_requests')).toBe(false);
    expect(isGitLabMRPath('/group/repo/-/merge_requests/')).toBe(false);
    expect(isGitLabMRPath('/group/repo/-/merge_requests/new')).toBe(false);
    expect(isGitLabMRPath('/group/repo/-/merge_requests/new/diffs')).toBe(false);
    expect(isGitLabMRPath('/dashboard/merge_requests')).toBe(false);
    expect(isGitLabMRPath('/group/repo/-/merge_requests/12abc')).toBe(false);
  });
});

describe('gitLabPatchUrl', () => {
  it('points at the merge request itself, whichever tab is open', () => {
    expect(gitLabPatchUrl('https://git.example.com', '/group/repo/-/merge_requests/12'))
      .toBe('https://git.example.com/group/repo/-/merge_requests/12.patch');
    expect(gitLabPatchUrl('https://git.example.com', '/gitlab/group/repo/-/merge_requests/12/diffs'))
      .toBe('https://git.example.com/gitlab/group/repo/-/merge_requests/12.patch');
  });

  it('returns null when the page is not a single merge request', () => {
    expect(gitLabPatchUrl('https://git.example.com', '/group/repo/-/merge_requests')).toBeNull();
  });
});
