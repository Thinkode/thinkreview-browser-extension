# ThinkReview - Version 2.3.20 Release Notes

**Release Date:** 1 December 2026

---

## 🎯 What's New

### Dependable review button after install or update 🔄

ThinkReview now **recovers more reliably** after you **install**, **update**, or when the browser restarts its background service. The **Generate Review** button and review panel should return on open pull request pages instead of staying missing until you refresh.

### Built-in Git hosts load right away 🌐

**GitLab**, **GitHub**, and **Azure DevOps** (including **visualstudio.com**) are registered in the extension manifest so review scripts can load on these sites **without extra permission prompts** for the default hosts you already use.

### Smoother panel startup on pull request pages ⚡

The review **trigger** and **panel** start in a clearer order so the UI does not try to create the panel twice. Pages that are not pull requests still get the button when appropriate, without unnecessary panel work.

### Better handling when you move between pull requests 🔀

On sites that navigate like a **single-page app** (for example **GitHub**, **Azure DevOps**, and **Bitbucket**), ThinkReview watches for URL changes and **brings back the review button and panel** when you open another pull request, including when platform detection loaded late on first visit.

---

## 🐛 Bug Fixes

- **Background tabs** pause heavy review UI recovery while the tab is hidden, and **resume when you switch back**, so background pages do not slow your browser.
- **Self-hosted and custom domains** are deduplicated and invalid saved entries are skipped so content script registration does not fail silently.
- **Registration health** is remembered across background worker restarts so recovery does not repeat unnecessarily when everything is already healthy.
- Open tabs are **re-activated** after install or update so already-open pull request pages pick up the extension without a manual refresh.

---

## 📞 Support

- **Bug reports:** Use the "Report a Bug" button in the review panel or extension
- **Feedback:** [Share your feedback](https://thinkreview.dev/feedback)
- **Chrome Web Store:** Leave a review

---

**Thank you for using ThinkReview!**