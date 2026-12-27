# Law Reviewer: overview, decisions and status

Read this first. It holds everything decided so far, so work can continue in any session.
When a feature is added or a decision is made, update this file in the same commit.

## What it is
A bar-style **essay reviewer for law students** (Philippines), at **https://review.abnjworks.com**.
- The quiz master (site owner, a teacher, not a developer) uploads a **question bank** per course, each essay question with its
  **guided answer**. Sample courses: Private International Law, Commercial Law 2, Election Law.
- A **quiz** draws a set of questions at random for each student (5, 10, 20… or a number per topic).
- Students write essays on a timed quiz page with **alt-tab / tab-switch warnings**.
- **Free AI models** grade each answer against the guided answer; students get points per question, an overall **percentage**,
  an **ALAC** breakdown (Answer, Legal basis, Application, Conclusion), key points made/missed, feedback, and the guided answer.

## Decisions made by the owner (don't re-ask)
| Topic | Decision |
|---|---|
| App | **Separate app and repo** from Exam Wizard (`rogz/online-exam-platform`, quiz.abnjworks.com). Copied its stack, code style and deploy scripts. `rogz/WebApp-for-Online-Exam` is the old, retired Google Sheets version: ignore it. |
| Look | First "like Exam Wizard's UI, in **maroon**", then "similar to **MIT's site** (web.mit.edu)": maroon top bar (#750014), bright red accent (#e3122c) incl. a red square button at the right of the bar, white page, light grey band, bold Helvetica-style type, black links with red underline, flat square panels. Dashboards keep Exam Wizard's layout (side menu + panels). Never use MIT's name, logo or content. Later: owner **disliked the red "_" underscores**, so the side menu has small line icons, a light grey highlight and a red bar on the open page, and lists use small red squares. |
| Leaving the page | Exam Wizard-style **alt-tab warnings** (configurable per quiz). |
| Questions | Bank uploaded per course (CSV), each with a guided answer; quiz draws 5/10/20… per student. |
| Scoring | Points set per question; overall score is a **percentage**. |
| AI | **Free models only**: Gemini, NVIDIA (build.nvidia.com), Groq, OpenRouter free models; fallback chain. Owner is fine with essays being sent to these providers. OpenCode was ruled out (it's a coding tool, not an API). Dec 2026: DeepSeek was considered as a backup and **declined because its API is not free** (prepaid). |
| Size | Fewer than 100 students. |
| Paying | Students need **credits or a day pass** to start a quiz. The owner adds them **by hand** in Accounts after the student pays (GCash, bank, cash); no online payment. **1 credit = 1 quiz try of up to 5 questions / 1 hour; bigger quizzes cost more, worked out by the site** (owner's decision, Dec 2026: 1 credit per 5 questions or per 60 minutes of time limit, whichever is more, at least 1; e.g. 10 questions or 2 hours = 2; both numbers in Site settings, 0 = don't count it); a **day pass = 24 hours** of quizzes, starting when the student starts a quiz with no credits left (order: running pass → credit → new pass). Signing up, joining courses and seeing results stay **free**. Staff never pay. |
| Admins | The owner can make other people **admin** or **quiz master** (Accounts). The main admin (ADMIN_EMAIL from set-up) can't be changed or turned off by other admins; nobody can change their own account there. |
| Safe Exam Browser | Owner wants takers to **use SEB**: per-quiz option "Students must use Safe Exam Browser", **on by default for new quizzes**. Outside SEB (quizzes without it), switching tabs / Alt+Tab **warns** as before. Inside SEB leaving is **only recorded** (SEB blocks tabs and other apps; Exam Wizard lesson: a flickering SEB pop-up voided a student). Staff can test quizzes without SEB. |
| Domain | review.abnjworks.com already points to the server (13.229.161.163, same as quiz.abnjworks.com). |
| Refunds (PayMongo pages, Dec 2026) | Unused credits or day passes: **money back within 7 days** (unused part of a pack too); used ones and started passes: no. **Credits never expire.** A quiz that failed because of the site: the try is removed and the **credit comes back**. No subscriptions or recurring charges. |

## How grading works
1. **Rubric (once per question)**, `src/grading.js` `makeRubric`: the AI turns the guided answer into 3–8 key points, each tagged
   `answer | basis | application | conclusion` with a weight (total 100), plus correct conclusion, accepted alternatives, notes.
   The quiz master edits and **approves** it; only approved questions are drawn. "Try on a sample answer" grades without saving.
   **Approved vs verified** (owner's decision, Dec 2026): in the question editor there are two boxes, *Approved* (drawn in quizzes) and
   *Verified* (the quiz master read it; ticking it ticks Approved). The bank's **Approve all N rubrics** button approves every waiting
   rubric at once, so they are used right away, but leaves them *Verify later*: verifying is only done one question at a time. The bank
   has a rubric filter (No rubric / Check rubric / Verify later / Verified) and the dashboard lists rubrics still to verify. Changing a
   question or its guided answer, or remaking its rubric with AI, clears both. Column `questions.rubric_verified`.
2. **Grading (once per answer)**, `gradeAnswer`: the AI only returns per key point `full | partial | none` with a quote and comment,
   ALAC comments, strengths, improvements, feedback, `alternative_answer`, `confidence`. **Points are computed in code**:
   `points × Σ(weight × credit) ÷ Σweight`, credit full 1 / partial 0.5 / none 0. ALAC % per part from the same weights.
   Answers under 3 words get 0 without calling the AI. Student text is wrapped in `<student_answer>` and the prompt says to ignore instructions in it.
3. **Quiz score** = Σ earned ÷ Σ max × 100 (`worker.recalcAttempt`).
4. **Needs review** when the AI flags an alternative answer or confidence < 0.6; students can also flag ("ask for a grade check").
   The review queue also lists answers no AI could grade. Quiz master can override points + comment, accept, or regrade.

## AI providers (`src/ai.js`)
OpenAI-style chat-completions endpoints, keys only in env (`GEMINI_API_KEY`, `NVIDIA_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`).
**All at their limit**: when every provider is resting after a rate limit, `chatJson` throws with `restingUntil`; "Make rubrics" (question bank)
gets `AI_RESTING` + `waitSeconds`, shows a countdown and retries the same question (up to 12 waits in a row; a Stop button), instead of
failing all the rest. (`fail()` takes extra JSON fields; the front-end error has `e.data`.)
Defaults (Dec 2026): Gemini `gemini-3.5-flash-lite`, Groq `openai/gpt-oss-120b`, NVIDIA and OpenRouter `auto` (picked from the
provider's model list). **Automatic switching**: in Dec 2026 all four old defaults had been retired and every rubric failed. Now, when a
provider says a model is gone, `findModel` uses the name the error suggests (Google does this) or reads the provider's `/models` list and
picks a current free chat model (`pickModel`), saves it in `settings.aiModels` and retries; the AI grading page shows "Switched
automatically from …". A model name typed by hand is kept unless it is retired. JSON mode is dropped when a model refuses it; thinking
models get extra tokens (Groq: `reasoning_effort: low`). Making rubrics stops after 3 failures in a row and says why.
Order and model names are settings (DB, admin page); each has a Test button. Temperature 0, JSON replies (fences tolerated).
A 429 rests that provider (Retry-After, max 10 min). Worker (`src/worker.js`): grades `aiConcurrency` answers at a time (default 2),
retries after 1, 3, 10, 30, 60, 180 min, then `failed` (review queue). Also hands in quizzes past their deadline (+60 s).
`AI_FAKE=1` loads `src/fake-ai.js` (keyword matcher) for local use without keys; tests use `ai.setMock`.

## Features
- **Accounts**: students sign up (can be turned off in Site settings), optional join code on the form; roles `student`,
  `master` (quiz master), `admin` (main admin from `ADMIN_EMAIL`/`ADMIN_PASSWORD` at start, more can be added). Admin adds accounts / resets passwords
  (temporary password, must change on sign-in), turns accounts off, changes roles (student / quiz master / admin). No email sending (no SMTP yet).
- **Profile** (top bar → My profile): full name (used on results), **nickname** (`users.nickname`, max 40; shown in the top bar, side
  menu and dashboard greeting) and **profile photo**. The page cuts the photo to a 256×256 JPEG; `POST /auth/avatar` accepts only JPEG/PNG/WebP
  (checked by the file's first bytes) up to 300 KB and stores it in table `avatars` (base64) so it isn't loaded with every request.
  `GET /api/auth/avatar/:id?v=<avatar_at>` serves it to signed-in users only, cached (the address changes with each new photo).
  Shown in the top bar, side menu, Accounts list and the dashboard's latest results. Admins can remove someone's photo in Accounts.
- **Credits** (`src/credits.js`): `users.credits`, `users.day_passes`, `users.pass_until`; `attempts.paid_with` (free | credit | pass);
  `credit_log` history. Price: `quiz.creditCost` (questions actually drawn + time limit); `attempts.credits_used`, given back in full
  when a try is deleted. Dashboard quiz cards and the quiz page show the price. Charged inside the transaction that creates the attempt (`/student/start`), so a failed start costs nothing;
  resuming costs nothing; deleting a try refunds a credit. Admin: Accounts → "Credits & passes" (add/remove with a note, history). Batch: tick students (or the header box for all students in the list) → **Give credits & passes** adds the same amount to each, in one go (adding only; `POST /api/master/credits/batch`, all or nothing, a history line each).
  Accounts list: search, Show (all / students / quiz masters and admins / email not verified / turned off), sort (name A–Z or Z–A, newest or oldest sign-ups, most tries, fewest credits) and a Signed up column.
  Site settings: "Students need a credit or a day pass" (`requireCredits`, default on) and "How to buy" text (`buyInfo`), shown to
  students on the dashboard ("My credits") and when they can't start. Quiz rules screen says what starting will use and has a
  "Credits left" box (red at 0); with none left, that is the first reason given (before Safe Exam Browser), with a "Buy credits"
  button when online payment is on.
- **Buying credits online** (`src/payments.js`, owner chose PayMongo, Dec 2026; account made, documents being verified):
  PayMongo **Checkout Sessions** (`POST https://api.paymongo.com/v1/checkout_sessions`, Basic auth with the secret key, amounts in
  centavos; field names checked against PayMongo's published SDKs because their docs site is blocked from the build container).
  Student: "Buy credits" on the credits panel → choices (credits on the left, day passes on the right, cheapest first) → PayMongo's page (GCash, Maya, QR Ph, cards…) → back to
  `/student?paid=<id>`, where the page asks `GET /student/payments/:id` until it is paid. **No webhook**: `payments.settle` asks
  PayMongo (`GET /checkout_sessions/:id`, a `payments[]` entry with status `paid`) on return and every minute in the background
  (`payments.start`, pending ones; expired after 24 h or when the session is inactive). Credits / day passes are added in one
  transaction by the check that moves it from pending to paid, so never twice; `credit_log` note "Bought online: … (₱…, LR-…)".
  Table `payments`. Site settings: on/off (`payOnline`, default off), the choices (`packages`: name, credits, day passes, price ≥ ₱20)
  and ways to pay (`payMethods`: qrph, gcash, paymaya, card, grab_pay, dob), plus the list of payments (Check now for waiting ones).
  Key: `PAYMONGO_SECRET_KEY` in the server's `.env` only (sk_test_… = test mode, sk_live_… = real money); the settings page shows which.
- **Safe Exam Browser** (`src/seb.js`, ported from Exam Wizard's `src/seb.js` with its fixes, commits 54a8e72 and 8c68a1c there):
  `/seb/<quizId>.seb` = plain XML settings (start page `/quiz?id=…`, quit page `/seb-quit`, `browserWindowWebView: 3` so SEB for Mac
  uses the modern engine, not the deprecated classic WebView). The quiz page offers a `sebs://…/seb/<id>.seb` link and install steps.
  SEB sends `X-SafeExamBrowser-ConfigKeyHash` = sha256(URL + Config Key); Config Key = sha256 of the settings as compact JSON (keys
  sorted ignoring case, without originatorVersion). Opening `/quiz?id=…` that way sets a signed 12-hour cookie `lrseb_…` for that quiz
  (`verified`, or `detected` when the user agent says SEB but the key doesn't match). The modern Mac engine may not send the header,
  so `public/assets/seb-js.js` sends `SafeExamBrowser.security.configKey` to `POST /api/seb-key` (`seb.checkJs`), same cookie.
  `/student/start` needs it (`SEB_REQUIRED`), checked before any credit is used. **Not yet confirmed with a real SEB**: until then
  `detected` is accepted; Site settings "Accept Safe Exam Browser only with this site's exact settings" (`sebStrict`) makes it
  `verified` only. `/seb-check` (and `/seb/check.seb`) is a test page. Inside SEB (`attempt.inSeb`) leaving is recorded, never
  warned or voided, client and server. Event `SEB` in the quiz log. No camera in Law Reviewer, so no camera/microphone settings.
- **Courses**: join code (6 letters, no look-alikes), join link `/?join=CODE`, students list, archive, new code.
  The quiz master's Courses page shows **cards** (owner asked to improve it, Dec 2026: long descriptions made the old table very tall):
  picture, name and how students join (Ask to join / Open to all / Code only), description cut to 3 lines with Read more, three
  number boxes (questions with how many are ready, students with "+N asking", quizzes), join code with Copy join link, Students and
  Edit. Archived courses are folded away at the bottom.
- **Browse courses** (student `#browse`, `GET /student/catalog`; owner asked for it "like online courses"): cards with name,
  description, number of quizzes / approved questions / students, and the student's status (joined, request sent, not approved).
  Per course: `courses.listed` ("Show under Browse courses", default on; off = code only, also hidden on the home page) and
  `courses.join_mode` (`request` = ask to join with an optional note, a quiz master approves; `open` = join right away).
  Table `join_requests` (pending / approved / declined; a declined or removed student can ask again; a student can cancel).
  Quiz master: "Asking to join" list at the top of Courses (approve / decline one, or choose several), "+N asking" on the course,
  badge on the Courses menu, dashboard "Needs your attention". The join code always works.
  **Course picture** (Courses → Edit → "Add a picture"): cut to a 960×540 JPEG in the page, saved with the course on Save
  (`POST /master/courses/:id/image`, up to 600 KB, JPEG/PNG/WebP checked by `util.parseImage`, table `course_images`,
  `courses.image_at`); served at `/api/auth/course-image/:id?v=…` to signed-in users. Without one, a maroon block with the
  course's initials. Shown on Browse courses cards, My courses and the quiz master's Courses list. **Read more** on a card
  (descriptions over 140 characters or with line breaks; clicking the picture or the name works too) opens the whole course:
  big picture, full description and the join button.
- **Question bank**: CSV `QuestionID,Topic,Question,GuidedAnswer,Points` (loose header names; preview before saving; same ID updates;
  **drag and drop** onto the upload box or anywhere on the Question bank page; Excel files get "save as CSV UTF-8" help;
  **sample CSV** for other quiz masters at `/assets/sample-questions.csv`, a copy of `docs/samples/private-international-law.csv` with a BOM for Excel);
  CSV download; editor with rubric editor; changing question/guided answer turns an approved rubric back to draft;
  delete = archive if already used. "Make rubrics with AI" for all questions without one (progress bar).
  The upload box has a course picker ("Add the questions to this course"): the owner once uploaded the PIL CSV into Commercial Law.
  **Move to another course** (`POST /master/questions/move`) moves the questions in the list (after search / topic / rubric filters);
  questions already answered in a quiz, or whose ID the other course already uses, stay.
- **New questions on retakes** (owner asked, Dec 2026): `quiz.draw(quiz, pool, seen)` with `quiz.seenBy(userId, courseId)` (from the
  student's answers in any quiz of the course): never-seen questions first, then fewest times seen, then seen longest ago; random among
  equals. Also per topic. When every question has been seen, it starts over with the oldest. Deleting a try forgets its questions.
- **Same questions on a retake** (owner asked, Dec 2026: "an option for students to take the test with the same set of questions";
  chose the student's choice on retakes, not one set for everyone): on a retake the rules screen asks "Which questions?": *New
  questions* (default) or *Same questions as my last try (N questions)*. `quiz.lastSet` = the questions of the student's last finished
  try of that quiz still in the pool, same order; `/student/start` with `sameSet: true`; price from that count; event `SAME_SET`.
- **Quizzes**: course, title, instructions, questions per student or per-topic counts, topic filter, time limit, opens/closes,
  tries per student (each try draws new questions, or the same ones if the student asks), warnings allowed (0–10) and after them: hand in / void / record only,
  copy-paste off, show guided answer, release scores immediately or manually, published, archive, delete (only if no attempts).
- **Quiz page** (`public/quiz.html`, `assets/quiz.js`): rules screen with "I agree"; one question at a time with number buttons,
  word count, autosave every 10 s and on leaving; timer from server time, auto hand-in at 0; reload resumes the same attempt
  (not counted as leaving). Leaving = `visibilitychange` hidden (TAB_SWITCH) or window without focus > 1.5 s (LEFT_WINDOW);
  one warning per time away, warning dialog, warnings pill; server counts (`/attempt/:id/leave`); away > 60 s = AWAY_TOO_LONG ends it.
- **Let voided students continue** (owner asked, Dec 2026): Results → "Let continue" on a voided row (or in its Open box), or
  "Let all voided continue (N)" for the quiz (`POST /master/attempts/:id/reopen`, `/master/quizzes/:id/reopen-voided`). Same attempt,
  questions and saved answers; `focus_warnings` back to 0; no credit; time = the minutes left when voided (at least 5; the quiz master
  can type another number for one student); no time limit stays none. Refused if the student already started another try (`OTHER_OPEN`).
  Event `REOPENED` in the log. **Reset warnings** (`/attempts/:id/reset-warnings`, event `WARNINGS_RESET`) for someone still taking it.
- **Results**: student result page (auto-refresh while grading; flag button; print); quiz master Results per quiz (stats, attempts,
  open attempt: answers, AI grading, override, regrade, log of events, hand in, delete attempt to allow a retake), CSV export.
- **Quiz master overview** (`#home`, `showHome` in `assets/master.js`, `GET /master/overview`): maroon welcome banner (greeting,
  one-line summary, quick buttons), 6 clickable cards with icons and a detail line (courses, questions, published quizzes,
  students, average score 30 days, to review), a column chart of quizzes handed in per day (last 14 days, site time zone
  `TIME_ZONE` default Asia/Manila; hover/focus tooltip per day), latest 6 results, a "Getting started" checklist that ticks itself
  (hidden once all 5 steps are done), and "Needs your attention". Owner asked for it to look less plain.
- **Pages**: `/` home (editorial MIT-style, public course list), `/student`, `/quiz?id=`, `/result?id=`, `/master` (#home, #courses,
  #bank, #quizzes, #results, #review, #ai, #users, #settings).
- **Teaser video** (owner asked, Dec 2026, "similar to" the Exam Wizard teaser they sent): "See it in one minute" on the home page,
  `public/assets/teaser.mp4` (64 s, 1280×720, with music; poster `teaser.webp`; plays muted while on screen, sound with the speaker
  button). Style: moving maroon background, pill tag + headline with a gold (quiz masters) or teal (students) accent word + 2–3 points
  on the left, the real page in a browser frame on the right with a camera zoom and a highlight ring, section cards, logo intro/outro.
  Made by `node tools/teaser-video.js [--hq]` (ffmpeg, python3 + numpy, Playwright): demo data and stand-in AI (`tools/teaser-demo.js`,
  made-up names, questions written for it), screenshots at 2×, every frame drawn at 1920×1080/30 fps; original music synthesized by
  `tools/teaser-music.py` (96 BPM, scenes change on its bars; drums rest under the students card). `--hq` also writes a 1080p copy
  for sharing (not in the repo). Re-make it when those pages change.
- **Printing a result** (owner asked, Dec 2026, "can students print their results?"): the result page's Print button (or Ctrl+P)
  gives a clean printout: print styles in `theme.css` hide the menu and buttons, keep the colors of the bars, put the site name and
  the student's name on top (`studentName` from `/student/result/:id`), and use plain blocks (grid/flex overlap at page breaks in
  Chrome); `beforeprint` opens the guided answers (only when the quiz shows them) and `afterprint` folds them back.
- **Printing in Safe Exam Browser** (owner tested, Dec 2026: "SEB prohibits us to print the result"): SEB blocks printing unless
  its settings allow it. The `.seb` settings now have `allowPrint: true` (key name from memory of SEB's settings; the SEB docs site
  could not be reached to confirm), which also changes the Config Key. The quiz page prints nothing (print style), so questions
  can't be printed during a quiz. Inside SEB the result page also shows **Quit Safe Exam Browser** and "Print does nothing? ...
  quit, open My results in your usual browser and print there", which works whatever SEB allows.
  Tested by the owner: printing works in SEB on **Windows**, not on **Mac** (Print does nothing: SEB for Mac ignores `print()`).
  So the Print button checks whether a print window opened (`beforeprint` within 0.8 s); if not, a dialog explains the steps
  (in SEB: Quit Safe Exam Browser, sign in on Safari/Chrome, My results, Print; elsewhere: Ctrl/Cmd+P or another browser).
- **Rubrics in one spreadsheet** (owner asked, Dec 2026: download all rubrics, edit them, upload to update them all): Question bank →
  **Download rubrics** (`GET /master/courses/:id/rubrics.csv`): one row per key point, columns QuestionID, Topic, Question, GuidedAnswer (first row only, for writing rubrics by hand; ignored on upload), Part, KeyPoint,
  Weight, Conclusion, Alternatives (separated by |), Notes, Status (question-level ones on the first row; a question without a rubric gets
  one empty row). **Upload rubrics** (`POST /master/courses/:id/rubrics/import`, preview then save): rows are grouped by QuestionID;
  only rubrics that changed are saved (`normalizeRubric` compared), "Approve the changed rubrics" (default on: approved, Verify later;
  off: Check rubric). Problems (unknown ID, wrong Part, bad Weight, rows of one question apart) skip that question. Dropping a file
  with a KeyPoint column on the bank page opens this upload, not the questions upload.
  Download rubrics follows the bank's filters (owner asked to download only the new questions): it sends the ids in the list
  (`POST /master/courses/:id/rubrics.csv { ids }`; all of them = plain GET) and says "Download rubrics (N)" when filtered. New filter
  **Added**: today / last 7 days / last 30 days (`createdAt`). Uploading a smaller file leaves the other questions as they are.
- **Results: All quizzes** (owner asked, Dec 2026): first choice in the Results dropdown. **Results opens on All quizzes** every time it is opened from
  the menu or dashboard (owner asked); a quiz's own Results button still opens that quiz. Every try of every quiz, newest first,
  with a Quiz column (title and course), the same numbers on top, a search box (student, quiz or course; also on one quiz) and
  Download CSV of all results (`GET /master/results/attempts`, at most 3000 shown; `GET /master/results.csv` has them all, with
  Course and Quiz columns). "Let all voided continue" stays per quiz; Let continue and Open work on each row.
- **Storage monitor** (owner asked, Dec 2026: "monitor the site storage usage"): everything (questions, answers, photos, course
  pictures) lives in the Neon database, so that is what fills up; the server disk only holds the app. `src/storage.js`, `GET
  /master/storage` (admins): database size vs Site settings "Database size limit (MB)" (`storageLimitMb`, default 512 = Neon free
  plan), its biggest parts in plain words, growth per month and months left (table `storage_log`, one row a day, written when an admin
  opens the dashboard or settings: no timer, so the sleeping Neon database is never woken), and the server disk (`fs.statfs`).
  Dashboard "Storage" box for admins; at 80% a red item in "Needs your attention". Full list in Site settings → Storage.
- **Policy pages for PayMongo** (PayMongo asked for Privacy Policy, Terms and Conditions, Return/Refund/Cancellation Policy,
  Recurring Payments Clause, Pricing in PHP, nature of business): public pages `/pricing`, `/terms`, `/privacy`, `/refunds`,
  made on the server by `src/legal.js` from Site settings (site name, packages and prices, payment methods, and the new
  **Business details**: `bizName`, `bizPhone`, `bizAddress`, shown in "Contact us"). Linked at the bottom of the home,
  student and quiz master pages and in Buy credits. Privacy follows the Data Privacy Act of 2012 and names the AI services and
  PayMongo. The texts are a plain-language draft, not legal advice; the owner should have them checked. Refunds themselves are made
  in the PayMongo dashboard, then the credits are removed in Accounts.
- **Multi-day passes** (owner asked, Dec 2026: "does 3-day or 7-day pass mean 3 or 7 days straight?" → add them): a pass lasts its
  number of days **in a row** (24 hours a day), e.g. a 7-day pass = 168 hours of unlimited quizzes. Packages have **Days each**
  (`passDays`, 1–31; 1 = day pass). Unused 1-day passes stay in `users.day_passes`; longer ones are a list of lengths in
  `users.long_passes` (`credit_log.pass_days` says which kind). A pass starts when the student presses **Start my pass now**
  (`POST /student/start-pass`, only when no pass is on) or by itself when they start a quiz with no credits left (day pass first,
  else the shortest). Once started it cannot be paused. Accounts → Credits & passes has "Days each" to add one by hand; Pricing
  shows "3 days in a row (72 hours)".
  The owner's existing choices named "2-Day Pass", "7-Day Pass + 2 Free Credits"… had been saved as N separate day passes; at the
  first start after this change they become 1 pass of N days (`payments.upgradeDayPassPackages`, once, flag `passesUpgraded`).
- **Email verification for new accounts** (owner asked, Dec 2026; chose **Gmail** over Resend): emails go through a Gmail account made
  for the site with an app password, set only in the server's `.env` (`SMTP_USER`, `SMTP_PASS`; optional `SMTP_HOST`, `SMTP_PORT`,
  `MAIL_FROM_NAME`); the owner can instead add GitHub Secrets `SMTP_USER` and `SMTP_PASS`, which every deploy writes into
  `~/law-reviewer/.env` (sent through ssh's input, never in the log). `src/mailer.js` (nodemailer; `MAIL_FAKE=1` keeps emails in memory for tests). Site settings → Email verification:
  status, **Send test email** to any address (`POST /master/mail-test { to }`), the switch `verifyEmail` (refused until emails are set up) and Gmail steps.
  When on, `POST /auth/register` makes the account with `email_verified = false`, emails a **Verify my email** link (`/verify?t=…`,
  24 hours, one use, token stored hashed in `email_tokens`) and signs nobody in; sign-in says "verify your email first" with **Send the
  email again** (`POST /auth/resend-verify`, 3 emails an hour per account). The link verifies, signs in and opens `/student?verified=1`.
  Signing up again before verifying updates the details and sends a new link. Accounts made before, and by admins, count as verified;
  Accounts shows "Email not verified" and **Mark email verified**. The Privacy Policy lists Google (Gmail).
- **Forgot your password?** (owner asked, Dec 2026): shown on the sign-in page only when emails are set up (`/auth/me`
  `site.canResetByEmail`; otherwise "ask your quiz master"). `POST /auth/forgot` always answers the same (does not reveal accounts;
  3 emails an hour per account, quietly). The email's **Reset my password** link (`/reset?t=…`, `email_tokens.purpose = 'reset'`,
  1 hour, one use) opens a server page to type the new password twice; `POST /auth/reset` saves it, marks the email verified, signs
  out other devices and signs the person in. Admins can still reset passwords by hand in Accounts.
- **Contact us form, no email on the site** (owner, Dec 2026: "I don't want my email to be exposed online"): public `/contact` page
  (name, email to reply to, subject, message; filled in for signed-in users) instead of a mailto link; the policy pages say "send us a
  message through our Contact us page". `POST /api/contact` (`src/routes/contact.js`): at most 5 per hour from one address, a hidden
  field drops robot messages. Saved in `contact_messages`; admins read them in the **Messages** tab (badge, "Needs your attention"),
  with Reply by email (opens their own email app), Copy email, Mark as done, Delete. The site sends no emails. The old `bizEmail`
  setting was removed (and its saved value deleted at start-up).
- **Student guide PDF** (owner asked, Dec 2026: walk takers through signing up, joining a course, taking a quiz and getting a grade,
  in the site's look, "as if talking to a grade schooler"): 11 A4 pages, maroon cover, numbered steps with real screenshots (yellow box =
  where to click), Safe Exam Browser (install, test, open, quit; added when the owner noticed it was missing), ALAC explained,
  key-point legend, "Words to know". The demo quiz requires SEB; the script then acts as SEB (user agent + key header = "detected"). Made by `node tools/student-guide.js out.pdf` (Playwright, demo data,
  stand-in AI, made-up names); the PDF is shared by the owner, not stored in the repo. Re-make it when the student pages change.

## Code
- Node 22, Express 5, `pg`; PGlite (optional dependency) when `DATABASE_URL` is empty (`./data`). With PGlite never call
  `db.query` inside `db.tx(...)`: use the transaction's `t.query`. Schema in `src/schema.sql`, run at every start (IF NOT EXISTS).
- `server.js` (pages, API, `.env` loader, `/healthz`, `/deploy-check`), `src/routes/{auth,student,master}.js`, `src/quiz.js`
  (drawing, quiz settings), `src/grading.js`, `src/ai.js`, `src/worker.js`, `src/settings.js` (cached in memory).
- Front end: plain HTML/CSS/JS, no build step. `assets/theme.css` = Exam Wizard's theme recolored + editorial overrides at the end;
  `assets/common.js` = `App` helpers (api with `X-Requested-With: fetch`, dialog, toast, topbar, `gradingHtml`).
- POSTs need the `X-Requested-With: fetch` header (blocks cross-site posts). Session cookie `lr_sid`.
- Tests: `npm test` (`test/run.js`): server side with in-memory DB and fake AI, 97 checks, must print `ALL PASSED`.
- Browser tests: `npm run test:browser` (`test/browser.js`), Playwright + Chromium, 34 checks: rules screen, typing/saving,
  paste blocked, tab switch and other-window warnings (pill, last-warning text), a short focus loss not counted, reload resumes
  and isn't counted, hand-in on the warning after the last one, result page, void mode, timer hand-in. Leaving the page is
  simulated by replacing `document.visibilityState` / `document.hasFocus()` before the page loads. Playwright is not a
  dependency (CI runs only `npm test`); run it locally where Playwright is installed, before changing `public/assets/quiz.js`.

## Hosting and deploy
- Same AWS Ubuntu server (Singapore, ~1 GB RAM + swap, nginx) as Exam Wizard and abnjworks.com. Runs as systemd service
  `law-reviewer` from `~/law-reviewer/app`, own Node in `~/law-reviewer/node`, settings in `~/law-reviewer/.env`, local port 3200+,
  memory capped (MemoryMax 320M). Own Neon PostgreSQL database (not Exam Wizard's).
  **Neon free plan = 100 compute-hours a month**; the database only stops using compute after 5 quiet minutes. Dec 2026 the site went
  down (502) after ~17 days: the grading worker asked the database for work every 3 s, and the PayMongo check every minute, so it
  never slept. Now (`src/worker.js`) the worker only queries when something is due (an answer to grade or retry, a quiz deadline +
  grace), once a minute while people use the site (`touch()` on every request), else every 6 hours; PayMongo pending payments are
  checked every minute only in the hour after a payment page was opened, then every 2 hours while one from the last day waits.
  **"Back soon" page**: if the database cannot be reached at start-up (checked with its own connection; other errors still crash, so a
  bad deploy rolls back), `server.js` answers every page with a 503 "We'll be back soon" (API: code `RESTING`), `/healthz` stays ok,
  and it retries the database every 5 minutes, then exits so systemd starts the full site.
- `.github/workflows/deploy.yml`: push to `main` → tests → copy to server over SSH → `deploy/remote-deploy.sh` (waits while a quiz
  is running, restarts, rolls back if it doesn't start). Needs repo secrets `SSH_HOST`, `SSH_USER`, `SSH_KEY` (same values as Exam Wizard).
- One-time: `bash ~/law-reviewer/app/deploy/setup-shared.sh` (asks admin email/password, Neon URL, AI keys; service; nginx file for
  `deploy/site-domain`; certbot HTTPS).
- Secrets never go in the repo or chat.

## Status (2026-12-10)
- Built and tested locally (all tests pass; clicked through sign-up → join → quiz → alt-tab warning → hand in → result, and the
  quiz master pages, in a browser with the fake AI). First commit made on the owner's PC.
- Pushed to GitHub (`main`). The first Actions run passed the tests; the deploy step was skipped because the repo has no
  `SSH_HOST` secret yet. Browser tests added (see Code).
- Repo secrets added, Neon project made, `setup-shared.sh` run (owner pasted the OpenRouter key into the NVIDIA question: check
  `.env` has it on the OPENROUTER line), site live at review.abnjworks.com. setup-shared.sh now also asks for the OpenRouter key.
- Deployed once (site running). Added since: UI icons, credits/day passes, more admins, Safe Exam Browser.
- **Not yet done**: test with a real Safe Exam Browser (Windows and Mac) via `/seb-check`, then consider turning on `sebStrict`;
  pressing Test for each AI key in AI grading (models are now picked automatically; owner has Gemini, Groq, OpenRouter; no NVIDIA key); real course content.

## Ideas not built yet
- Sign in with the same account as Exam Wizard; email for password reset;
  essay grading inside Exam Wizard using this grading engine; per-course statistics (weak topics); timed bar-exam mock with many subjects.
