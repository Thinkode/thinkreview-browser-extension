# ThinkReview - Version 2.3.21 Release Notes

**Release Date:** 4 December 2026

---

## 🎯 What's New

### Clearer Bitbucket setup in the browser 🪣

ThinkReview needs your permission to run on **bitbucket.org**. Without it, the review button does not appear on Bitbucket pull requests. That step is now hard to miss:

- When you open the extension popup on a **bitbucket.org** page and the permission is missing, a banner asks you to **Allow** it in one click.
- The **Bitbucket** page in the popup shows the setup in order: **1. Allow Bitbucket in the browser**, **2. Connect your account**, or use an app password or API token instead.
- Clicking **Connect** for Bitbucket asks for the browser permission first, so the button appears as soon as you are connected.

### Bitbucket permission during portal onboarding 🧭

When you choose **Bitbucket Cloud** while setting up your account on the ThinkReview portal, onboarding now asks you to allow ThinkReview on bitbucket.org in your browser, and confirms once it is allowed.

### Connect Bitbucket straight from the review panel 🔗

If Bitbucket is not connected when you start a review, the review panel now shows two options:

- **Connect with Bitbucket** (recommended) opens the Bitbucket sign-in and approval page directly.
- **Use an app password or API token** opens the extension popup, with a link to the setup guide.

### Faster answers when an account is not connected ⚡

On **Bitbucket Cloud** and **Azure DevOps** with **ThinkReview Cloud**, ThinkReview checks your portal Integrations before starting a review. If the account is not connected, the panel tells you how to connect it right away, instead of the review failing partway through.

### GitLab reviews on every MR tab 🦊

On GitLab merge requests, ThinkReview recognises the MR on any tab (such as **Changes**, **Commits**, or **Overview**) and loads the correct patch for that merge request.

### Clearer messages when a review cannot run 📋

When something stops a review, the panel explains the reason in plain language (for example missing credentials or not being on a pull request page), so you know what to do next without a vague error.

---

## ✨ Additional Improvements

### Smoother extension popup after sign-in 🔐

The popup shows **Ready to generate AI reviews** only after your account information has loaded, and reloads more cleanly after portal sign-in without duplicate requests.

### Fewer surprise automatic reviews 🛑

If you leave a pull request page before a scheduled automatic review runs, ThinkReview cancels that run instead of treating the new page as an unsupported review target.

---

## 🐛 Bug Fixes

- **Firefox:** after signing in from the extension, the **Back to your review** dialog on the portal no longer gets stuck with every button disabled.
- **Account sync:** signing in and syncing your ThinkReview account is more reliable when the server returns your user profile in different supported formats.
- **Privacy:** diagnostic error reports avoid sending full pull request URLs when they are not needed to fix the issue.

---

## 📞 Support

- **Bug reports:** Use the "Report a Bug" button in the review panel or extension
- **Feedback:** [Share your feedback](https://thinkreview.dev/feedback)
- **Chrome Web Store:** Leave a review

---

**Thank you for using ThinkReview!** 🚀