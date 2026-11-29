# ThinkReview - Version 2.3.20 Release Notes

**Release Date:** 2 December 2026

---

## 🎯 What's New

### Built-in Git hosts work out of the box 🌐

ThinkReview now loads on **GitLab.com**, **GitHub.com**, and **Azure DevOps** using the extension’s built-in site list. You do not need to grant extra host permissions just to see the review button on those standard cloud URLs.

### Better navigation on single-page pull request sites 🔁

On **GitHub**, **Azure DevOps**, and **Bitbucket**, moving between pull requests in the same tab recovers the review button and panel more reliably. The extension re-checks the page when you navigate, when a tab becomes visible again, and after an update when the old page context can no longer run.

### Self-hosted domains register more cleanly 🏢

Adding or editing **GitLab**, **GitHub Enterprise**, **Azure DevOps Server**, or **Bitbucket Data Center** hosts in the popup is less error-prone: overlapping entries are deduplicated, invalid saved domains are ignored during recovery, and registration is retried automatically when permissions change or the browser restarts.

---

## 🐛 Bug Fixes

- The **review button** and panel appear again after **install**, **update**, or when the **background worker restarts**, including on tabs that were already open.
- **Background tabs** skip heavy UI recovery while hidden, so switching back to a PR tab brings the button back without unnecessary delay.
- **Initial panel startup** is serialized so the recovery logic does not create duplicate panels or race with the first load.
- **Content script registration** state is preserved across worker restarts, so a brief interruption does not leave custom hosts unregistered.

---

## 📞 Support

- **Bug reports:** Use the "Report a Bug" button in the review panel or extension
- **Feedback:** [Share your feedback](https://thinkreview.dev/feedback)
- **Chrome Web Store:** Leave a review

---

**Thank you for using ThinkReview!** 🚀