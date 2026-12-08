// Stand-in for services/cloud-service.js in tests that load it through chrome.runtime.getURL.
export const CloudService = {
  getUpgradePromptConfig: async (email) => globalThis.__fakeUpgradeConfig(email)
};
