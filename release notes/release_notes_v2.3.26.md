# ThinkReview - Version 2.3.26 Release Notes

**Release Date:** 31 December 2026

---

## 🎯 What's New

### Self-hosted servers, set up from the portal 🏢

- When you connect a self-hosted **GitLab** or **Azure DevOps Server** in the ThinkReview portal, you can now allow that server for the extension from the same setup step, without opening the extension settings.
- On **Azure DevOps Server**, reviews use the connection you saved in the portal, so you no longer need to save a token in the extension as well.
- A token saved in the extension keeps working: it is used when the portal has no connection for your server, and as a backup if the portal connection cannot read the pull request.
- The extension popup offers the Azure DevOps Servers you connected in the portal, so you do not have to type the address again.

---

## 🐛 Bug Fixes

- Azure DevOps Server: a second review on the same pull request no longer fails with "A project name is required" when the repository has the same name as its project.
- Clearer messages when ThinkReview cannot reach your Azure DevOps Server, or when the saved server address is incomplete.

---

## 📞 Support

- **Bug reports:** Use the "Report a Bug" button in the review panel or extension
- **Feedback:** [Share your feedback](https://thinkreview.dev/feedback)
- **Chrome Web Store:** Leave a review

---

**Thank you for using ThinkReview!** 🚀
