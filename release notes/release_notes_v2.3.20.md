# ThinkReview - Version 2.3.20 Release Notes

**Release Date:** 1 December 2026

---

## 🎯 What's New

### More reliable review button after install or update 🔄

ThinkReview now **recovers automatically** when the extension is freshly installed, updated, or the browser restarts in the background. Review buttons and the integrated panel are brought back on supported pull request pages without needing a manual refresh as often.

### Built-in Git hosts load right away 🌐

**GitLab.com**, **GitHub.com**, and **Azure DevOps** use manifest-based scripts so the review UI can appear on these sites **without waiting for extra host permissions**. Custom or self-hosted domains still register dynamically when you add them in settings.

### Smoother panel startup on pull request pages ⚡

Initial review panel setup is **serialized** so recovery work does not fight with first paint. That reduces duplicate panels and makes the first load feel steadier when you open a merge or pull request page.

---

## 🐛 Bug Fixes

- **Missing review buttons** after install, update, or a background service worker restart are detected and fixed more consistently.
- **Invalid saved domain entries** are skipped during script recovery so one bad URL does not block the rest of your hosts.
- **Duplicate custom origins** are deduplicated and script IDs no longer collide when the same host is saved more than once.
- **Hidden tabs** pause heavy recovery work until you return, which saves CPU and avoids race conditions in background tabs.
- **Single-page app navigation** on GitHub and similar sites re-checks the page and **re-injects the review button** when you move between pull requests without a full reload.
- **Extension update safety**: older page tabs detect when their extension context is gone instead of running broken recovery logic.
- **GitHub Enterprise** domain changes in storage trigger content script updates alongside GitLab, Azure, and Bitbucket settings.

---

## 📞 Support

- **Bug reports:** Use the "Report a Bug" button in the review panel or extension
- **Feedback:** [Share your feedback](https://thinkreview.dev/feedback)
- **Chrome Web Store:** Leave a review

---

**Thank you for using ThinkReview!** 🚀