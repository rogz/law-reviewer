# Law Reviewer: notes for Claude

Bar-style essay reviewer for law students (review.abnjworks.com). Quiz masters upload essay questions with guided answers;
quizzes draw N questions per student; free AI models grade each essay against an approved rubric. Sister app of Exam Wizard
(rogz/online-exam-platform), same stack and look (maroon, editorial style), separate repo, service, database and deploy.

**Read [`docs/overview.md`](docs/overview.md) first**: the owner's decisions, how grading works, all features, hosting and
current status (what is done and what is not). When a feature is added or a decision is made, update that file in the same commit.

- Node 22, Express 5, `pg`; PGlite when `DATABASE_URL` is empty. With PGlite never call `db.query` inside `db.tx(...)`.
- Grading: `src/grading.js` (the AI only judges key points; points come from rubric weights), `src/ai.js` (providers, fallback),
  `src/worker.js` (queue, retries). `AI_FAKE=1` = keyword matcher for local runs.
- Run `npm test` before pushing; it must print `ALL PASSED`. After changing the quiz page, also `npm run test:browser`. Pushing to `main` deploys (`.github/workflows/deploy.yml`).
- Secrets (AI keys, Neon URL) live only in `~/law-reviewer/.env` on the server and GitHub Secrets: never commit or ask for them in chat.
- Text for users is plain and friendly; the owner is a teacher, not a developer.
