# ThinkReview - Version 2.3.22 Release Notes

**Release Date:** 7 December 2026

---

## 🎯 What's New

### More reliable GitLab merge request detection 🦊

ThinkReview now recognizes a **single merge request** on GitLab more accurately, including the **Diffs** and **Commits** tabs. It no longer treats the merge request **list**, **dashboard**, or **New merge request** pages as if you were on an open MR—so you should see fewer mistaken review attempts on the wrong screen.

Reviews also build the correct **patch** link from whichever MR tab you are viewing, not only the main overview page.

### Smoother extension popup after sign-in ✨

When you sign in from the ThinkReview portal, the popup refreshes in a simpler way so your account is not loaded twice in a row.

The green **Ready to generate AI reviews** message appears only after your review count and subscription details have actually loaded. If loading fails, you see the error state instead of a misleading ready message.

Opening the popup shares one user-data request instead of several at once, which cuts down duplicate loading and duplicate error reports.

### News banner loads more patiently 📣

The optional news message in the extension waits a bit longer on a slow connection. A timeout no longer counts as a failure worth reporting—you simply may not see a banner that time.

---

## 🐛 Bug Fixes

- **Automatic reviews:** If you leave a pull or merge request page before an automatic review starts, ThinkReview cancels that scheduled run instead of failing with an “unsupported platform” error on the new page.
- **Sign-in sync:** Account sync after login works with the latest shape of data returned from ThinkReview Cloud, as well as older responses.
- **Error reporting:** Hitting your review limit no longer sends noise to our error tracker. Crash reports scrub private repository paths from stack traces more thoroughly. For a small set of hard-to-diagnose review failures, ThinkReview may include the page address **without** query strings or secrets so we can fix URL detection issues.

---

## 📞 Support

- **Bug reports:** Use the "Report a Bug" button in the review panel or extension
- **Feedback:** [Share your feedback](https://thinkreview.dev/feedback)
- **Chrome Web Store:** Leave a review

---

**Thank you for using ThinkReview!** 🚀