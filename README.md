# SGS Test Build — Issue Tracker

Welcome! This public repository collects bug reports, technical feedback and feature suggestions for SGS test builds. Test builds contain experimental changes and may be unstable. Your reports help improve stability and gameplay.

## Submit feedback

- [Report a bug](https://github.com/VoteableDuck/SGS-Issues/issues/new?template=bug_report.yml)
- [Request a feature](https://github.com/VoteableDuck/SGS-Issues/issues/new?template=feature_request.yml)
- [Browse existing issues](https://github.com/VoteableDuck/SGS-Issues/issues)

## Bug reports

Search existing issues first and test the latest available build whenever possible. Include the exact build, platform, device and OS, a clear description, reproduction steps (or what you were doing), expected behavior, and frequency. Screenshots, recordings and sanitized logs are helpful. For rendering or performance issues, include graphics API, settings, resolution and FPS when known. Report unrelated issues separately.

## Feature requests

Describe the proposed feature, why it would improve SGS, and relevant examples or references. Suggestions are evaluated on feasibility, priorities and gameplay impact. Submission does not guarantee implementation.

## Issue status

| Label | Meaning |
| --- | --- |
| Needs Triage | Awaiting initial maintainer review. |
| Under Investigation | The issue is being investigated. |
| Confirmed | The reported issue has been verified. |
| In Progress | A fix or improvement is being developed. |
| Needs Testing | Further testing or verification is required. |
| Fixed | A fix is implemented; release or verification may be pending. |
| Under Review | The suggestion is being evaluated. |
| Planned | The change is planned for future development. |
| Needs More Discussion | Further discussion is required. |
| Cannot Reproduce | The reported issue could not be reproduced. |
| Resolved | The issue has been addressed. |
| Works As Intended | The behavior is intentional. |
| Won't Fix | The issue or request will not be addressed. |
| Duplicate | Duplicates another issue. |
| Waiting for Response | Awaiting a response from the reporter. |
| Missing Information | Additional information is required. |
| Response Received | The original reporter has responded. |
| No Response | The reporter has not responded within the configured period. |
| Reopen Requested | The original reporter has requested further review. |
| Triage Hold | Automated triage is paused for maintainer review. |
| Suspected Spam | The submission may contain filler or unrelated material. |
| Rate Limited | The reporter has submitted several issues in a short time. |
| Needs Manual Review | The bot needs a human decision or could not validate an analysis. |
| Spam | A maintainer has confirmed spam. |

Fixed means a fix has been implemented, not necessarily released. Resolved, Works As Intended, Won't Fix and Duplicate are maintainer decisions. Potential Duplicate and Potential Regression are suggestions, not confirmed findings.

## Automated and AI-assisted triage

A rule-based GitHub Actions bot categorizes reports and assists with tracking. If you explicitly select **Allow AI-assisted analysis**, sanitized excerpts of the public issue text may be sent to the OpenAI API for preliminary analysis, classification, related-issue suggestions and follow-up questions. Attachments are not downloaded or sent to the API. Redaction is best effort, not a guarantee; never post personal information, credentials, confidential content or private files. Selecting **Do not use AI** retains normal rule-based review. You can change your preference by editing the form or contacting a maintainer.

AI responses may be inaccurate and are not confirmed diagnoses or development commitments. Maintainers retain control of priority, closure, reopening and final decisions. If the API is unavailable, normal rule-based processing continues. See [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data).

## Moderation and recovery

The bot checks free-text answers, repeated reports and submission frequency before acknowledging an issue or contacting OpenAI. Use the description, reproduction steps and expected behavior to describe the problem in your own language. If your report is on hold, edit that report with more detail. Please avoid reposting it. A maintainer can release it.

- The default limits allow three reports per ten minutes and eight per rolling 24 hours per author. Closed reports count too. The limits in [bot-config.json](.github/bot-config.json) pause automated processing. They do not prevent GitHub submissions.
- The bot checks for repeated answers and matching reports from the same author. A burst alone does not earn a spam label. Held reports and confirmed spam are excluded from reminders, normal issue counts and AI comparison data.
- A high-confidence AI spam assessment can place a report on hold. Ambiguous or low-confidence output stays unpublished and goes to manual review. Only maintainers confirm spam, close issues or lock discussions.
- Review the [hold queue](https://github.com/VoteableDuck/SGS-Issues/issues?q=is%3Aissue+is%3Aopen+label%3A%22Triage+Hold%22). A maintainer with write access can comment `/approve` on an open issue to resume triage. This respects the reporter's AI preference and the `AI Disabled` label. A previous acknowledgment is not repeated. To request another analysis, use `/ai analyze`. For confirmed abuse, apply `Spam` and close as not planned.

### Checking the bot

The Actions log and run summary distinguish `ai-reviewed` from rule-only processing, holds, low confidence, refusal, truncation, output validation errors and HTTP failures. A green run can mean a safe fallback. Check the outcome before counting an AI review. Diagnostics omit the original report and raw model response.

Run `node --test tests/*.test.mjs` for offline tests. For an optional live check, a maintainer pushing a bot or test change to `main` can include a line containing only `SGS-Check-AI: true` in the tip commit message. The first run makes one billable request using a synthetic audio issue, without real issue text, candidates or public comments. Check the run summary for the returned model and the expected Audio classification.

## Reporting guidelines

Keep feedback respectful, constructive and relevant. Avoid duplicate reports and repeated requests for estimated release dates. Provide additional information when requested. This repository is for development feedback, not game distribution or general discussion.

Thank you for testing SGS!
