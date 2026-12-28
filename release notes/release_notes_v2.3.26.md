# ThinkReview - Version 2.3.26 Release Notes

**Release Date:** 31 December 2026

---

## 🎯 What's New

### Self-hosted and company servers 🏢

- You can review pull requests on **Azure DevOps Server** using the connection you set up in the **ThinkReview portal**, without typing your server address again in the extension.
- When you connect a company server in the portal, ThinkReview can open a small **Allow** window so you can approve that site in your browser in one step.
- In the extension popup, servers linked from the portal show an **Allow ThinkReview on…** button when your browser still needs permission for that host.
- On company servers, ThinkReview tries your **portal connection first**. If the cloud cannot reach an on-premise server, it **automatically retries** using a personal access token saved in the extension, when you have one.
- Status badges for Azure DevOps Server now reflect whether the portal connection is actually usable for that host, not just whether a server was listed.

---

## 🐛 Bug Fixes

- Clearer guidance when ThinkReview **cannot reach** your server from the cloud versus when the **server address** in the portal does not look right.
- A second automatic review on a company server no longer cancels a review you started manually while the first run was still finishing.
- Adding servers from the portal is handled **one at a time** so permission prompts stay reliable.

---

## 📞 Support

- **Bug reports:** Use the "Report a Bug" button in the review panel or extension
- **Feedback:** [Share your feedback](https://thinkreview.dev/feedback)
- **Chrome Web Store:** Leave a review

---

**Thank you for using ThinkReview!** 🚀