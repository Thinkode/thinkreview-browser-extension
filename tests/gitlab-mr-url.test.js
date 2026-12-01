import { GITLAB_MR_PATH_PATTERN, isGitLabMRPath } from '../utils/gitlab-mr-url.js';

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

describe('GITLAB_MR_PATH_PATTERN', () => {
  it("captures the merge request's own path, whichever tab is open (content.js adds .patch)", () => {
    expect('/group/repo/-/merge_requests/12'.match(GITLAB_MR_PATH_PATTERN)[1])
      .toBe('/group/repo/-/merge_requests/12');
    expect('/gitlab/group/repo/-/merge_requests/12/diffs'.match(GITLAB_MR_PATH_PATTERN)[1])
      .toBe('/gitlab/group/repo/-/merge_requests/12');
  });

  it('is the same pattern content.js uses', async () => {
    const { readFile } = await import('node:fs/promises');
    const content = await readFile(new URL('../content.js', import.meta.url), 'utf8');
    expect(content).toContain(`const GITLAB_MR_PATH_PATTERN = ${GITLAB_MR_PATH_PATTERN.toString()};`);
  });
});
