# Law Reviewer

A bar-style essay reviewer for law students, at **https://review.abnjworks.com**.

- The quiz master uploads a **question bank** for each course (e.g. Private International Law, Commercial Law 2, Election Law), each question with its **guided answer**.
- A **quiz** draws a set of questions at random for each student (5, 10, 20… or a number per topic).
- Students write essays on a timed quiz page. Leaving the page (other tab, Alt+Tab, another app) gives a **warning**; after the allowed warnings the quiz is handed in, voided, or only recorded, as the quiz master chooses.
- Each answer is graded by a **free AI model** against the guided answer: a score per question, an overall **percentage**, an **ALAC** breakdown (Answer, Legal basis, Application, Conclusion) and feedback.
- The quiz master can review and change any grade. Students can ask for a grade check.

Same set-up as Exam Wizard (Node 22, Express 5, PostgreSQL on Neon, plain HTML/CSS/JS), running as its own service on the same server.

## How the grading works

1. **Rubric (once per question).** The AI reads the guided answer and drafts key points, each tagged A / L / A / C with a weight. The quiz master checks, edits and **approves** it. Only questions with an approved rubric are drawn in quizzes. In the question editor you can try the rubric on a sample answer first.
2. **Grading (once per answer).** The AI only says which key points the student made (full / partial / missing), quoting the student, and writes feedback. The points are worked out by the site: `points × (weights earned ÷ all weights)`, with partial = half. So the same judgment always gives the same score, whatever model graded it.
3. **Quiz score** = all points earned ÷ all points × 100%.
4. **Review queue:** answers a student asked to be checked, answers the AI was unsure about (or thinks are an alternative answer), and answers no AI could grade.

Answers with fewer than 3 words get 0 without asking the AI.

### AI providers (all have free tiers)

| Provider | Key in `.env` | Get a key |
|---|---|---|
| Google Gemini | `GEMINI_API_KEY` | https://aistudio.google.com/apikey |
| NVIDIA | `NVIDIA_API_KEY` | https://build.nvidia.com |
| Groq | `GROQ_API_KEY` | https://console.groq.com/keys |
| OpenRouter (free models) | `OPENROUTER_API_KEY` | https://openrouter.ai/keys |

At least one key is needed; two or more give a fallback. They are tried in the order set in **Quiz master → AI grading**, where you can also change the model names and test each key. When a provider fails or hits its free limit, the next one grades the answer; when all fail, the answer is tried again after 1, 3, 10, 30, 60 and 180 minutes, then waits in the review queue.

### Buying credits online (PayMongo)

Put `PAYMONGO_SECRET_KEY=sk_test_…` (testing) or `sk_live_…` (real payments) in `~/law-reviewer/.env` on the server and restart
(`sudo systemctl restart law-reviewer`). Then turn it on and set the prices in **Site settings → Buying credits online**. Credits are added by
themselves once PayMongo shows the payment as paid (checked when the student comes back, and every minute). No webhook is needed.

## Question bank CSV

First row: `QuestionID,Topic,Question,GuidedAnswer,Points`. A ready-made sample is on the site at `/assets/sample-questions.csv` (also a **Download sample CSV** button in Upload questions). You can drag the file onto the Question bank page. Save as **CSV UTF-8**. Uploading a row with an existing QuestionID updates that question. Examples: [`docs/samples/`](docs/samples/).

## Putting it on the server (one time)

1. **Database:** in Neon, make a new project (or a new database) for Law Reviewer and copy its connection string. Don't reuse Exam Wizard's database.
2. **AI keys:** get at least one key from the table above.
3. **GitHub secrets:** in this repository, open **Settings → Secrets and variables → Actions** and add the same three secrets as Exam Wizard: `SSH_HOST`, `SSH_USER`, `SSH_KEY`.
4. **First deploy:** **Actions → Test and deploy → Run workflow**. This copies the files to `~/law-reviewer/app` on the server.
5. **Set-up:** log in to the server and run:
   ```
   bash ~/law-reviewer/app/deploy/setup-shared.sh
   ```
   It asks for your admin email and password, the Neon connection string and the AI keys (nothing is shown on screen), creates the `law-reviewer` service on a free local port (3200+), adds `review.abnjworks.com` to nginx and turns on HTTPS. Exam Wizard and the other sites are not touched.

After that, every push to `main` runs the tests and deploys. Deploys wait while students are taking a quiz.

To add or change an AI key later: `nano ~/law-reviewer/.env`, then `sudo systemctl restart law-reviewer`.

## On your own computer

```
npm install
AI_FAKE=1 ADMIN_EMAIL=admin@local.test ADMIN_PASSWORD=admin-pass-1 npm start
```

With no `DATABASE_URL`, a built-in database is kept in `./data`. `AI_FAKE=1` uses a simple keyword matcher instead of a real AI, so you can try everything without a key. Or copy `.env.example` to `.env` and fill it in.

`npm run test:browser` checks the quiz page in a real browser (warnings, reload, hand-in, timer); it needs Playwright (`npm i -D playwright && npx playwright install chromium`).

`npm test` runs the server-side tests with a throw-away database and a fake AI (`TEST_DATABASE_URL=postgres://…` to test against a real, empty PostgreSQL database).

## Files

```
server.js              pages, API, start-up
src/grading.js         rubrics, grading prompts, scoring from the weights
src/ai.js              the free AI providers and the fallback order
src/worker.js          grading queue, retries, handing in quizzes whose time ran out
src/quiz.js            drawing questions, quiz settings
src/routes/            auth, student (taking quizzes, results), master (quiz master pages)
src/schema.sql         database tables (created on every start if missing)
public/                pages: index (home), student, quiz, result, master
deploy/                server set-up and deploy scripts
```
