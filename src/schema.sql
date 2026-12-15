-- Law Reviewer: database schema (PostgreSQL 14+ or PGlite).
-- Safe to run on every start: everything is "IF NOT EXISTS".

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,            -- stored lower-case
  password_hash text NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL CHECK (role IN ('student', 'master', 'admin')), -- master = quiz master
  student_no    text,
  school        text,
  must_change_password boolean NOT NULL DEFAULT false,
  disabled      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

-- A subject, e.g. Private International Law. Students join with the join code.
CREATE TABLE IF NOT EXISTS courses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  join_code   text NOT NULL UNIQUE,
  archived    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS enrollments (
  course_id  uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_id, user_id)
);

-- The question bank: essay questions with their guided answers and the grading rubric made from it.
CREATE TABLE IF NOT EXISTS questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id     uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  qcode         text NOT NULL,                   -- the quiz master's own ID, e.g. PIL-001
  topic         text NOT NULL DEFAULT '',
  question      text NOT NULL,
  guided_answer text NOT NULL,
  points        numeric NOT NULL DEFAULT 10 CHECK (points > 0),
  rubric        jsonb,                           -- see src/rubric.js
  rubric_status text NOT NULL DEFAULT 'none' CHECK (rubric_status IN ('none', 'draft', 'approved')),
  rubric_model  text,
  archived      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (course_id, qcode)
);

CREATE TABLE IF NOT EXISTS quizzes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id       uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title           text NOT NULL,
  instructions    text NOT NULL DEFAULT '',
  draw_count      integer NOT NULL DEFAULT 5,       -- questions per student, drawn at random from the pool
  topics          jsonb NOT NULL DEFAULT '[]',      -- pool: only these topics (empty = whole bank)
  topic_counts    jsonb NOT NULL DEFAULT '{}',      -- optional: { "Topic": n } instead of draw_count
  time_limit_min  integer NOT NULL DEFAULT 0,       -- 0 = no limit
  opens_at        timestamptz,
  closes_at       timestamptz,
  max_attempts    integer NOT NULL DEFAULT 0,       -- 0 = unlimited
  focus_warnings  integer NOT NULL DEFAULT 2,       -- alt-tab / tab-switch warnings before focus_action
  focus_action    text NOT NULL DEFAULT 'submit' CHECK (focus_action IN ('submit', 'void', 'record')),
  block_copy_paste boolean NOT NULL DEFAULT true,
  show_guided     boolean NOT NULL DEFAULT true,    -- show the guided answer on the result page
  release_mode    text NOT NULL DEFAULT 'immediate' CHECK (release_mode IN ('immediate', 'manual')),
  released        boolean NOT NULL DEFAULT false,
  published       boolean NOT NULL DEFAULT false,
  archived        boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS attempts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id        uuid NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status         text NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS', 'SUBMITTED', 'VOIDED')),
  started_at     timestamptz NOT NULL DEFAULT now(),
  deadline       timestamptz,
  submitted_at   timestamptz,
  last_seen      timestamptz NOT NULL DEFAULT now(),
  focus_warnings integer NOT NULL DEFAULT 0,
  left_count     integer NOT NULL DEFAULT 0,
  end_reason     text,                              -- why it ended (time up, left the page, voided…)
  points_earned  numeric,
  points_total   numeric,
  score_pct      numeric,
  pending        integer NOT NULL DEFAULT 0         -- answers still being graded
);
CREATE INDEX IF NOT EXISTS attempts_quiz ON attempts (quiz_id);
CREATE INDEX IF NOT EXISTS attempts_user ON attempts (user_id);

CREATE TABLE IF NOT EXISTS answers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id    uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id   uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  position      integer NOT NULL,
  body          text NOT NULL DEFAULT '',
  points_max    numeric NOT NULL,
  points_earned numeric,
  grade_status  text NOT NULL DEFAULT 'waiting' CHECK (grade_status IN ('waiting', 'pending', 'grading', 'done', 'failed')),
  grading       jsonb,                              -- the AI's (or quiz master's) breakdown, see src/grading.js
  graded_by     text,                               -- provider/model, or 'quiz master'
  tries         integer NOT NULL DEFAULT 0,
  next_try_at   timestamptz,
  last_error    text,
  overridden    boolean NOT NULL DEFAULT false,
  master_comment text,
  needs_review  boolean NOT NULL DEFAULT false,     -- AI unsure, or an alternative answer
  flagged       boolean NOT NULL DEFAULT false,     -- the student asked for a review
  flag_note     text,
  review_done   boolean NOT NULL DEFAULT false,
  graded_at     timestamptz,
  UNIQUE (attempt_id, position)
);
CREATE INDEX IF NOT EXISTS answers_queue ON answers (grade_status, next_try_at);

CREATE TABLE IF NOT EXISTS events (
  id         bigserial PRIMARY KEY,
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  event      text NOT NULL,
  detail     text NOT NULL DEFAULT '',
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_attempt ON events (attempt_id);

-- Credits and day passes (added by the admin by hand after the student pays).
-- 1 credit = 1 quiz try. A day pass gives 24 hours of quizzes from the moment it is first used.
ALTER TABLE users ADD COLUMN IF NOT EXISTS credits integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS day_passes integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pass_until timestamptz;
-- Multi-day passes (owner, Dec 2026): unused passes longer than 1 day, as a list of their lengths in days, e.g. [3, 7].
-- 1-day passes stay in day_passes. A pass runs that many days in a row (24 hours a day) from when it starts.
ALTER TABLE users ADD COLUMN IF NOT EXISTS long_passes jsonb NOT NULL DEFAULT '[]';
-- how a try was paid: free | credit | pass
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS paid_with text;

CREATE TABLE IF NOT EXISTS credit_log (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_user    uuid REFERENCES users(id) ON DELETE SET NULL,  -- the admin who added it; null when used by the student
  credits    integer NOT NULL DEFAULT 0,                    -- change: +5 added, -1 used
  day_passes integer NOT NULL DEFAULT 0,
  note       text NOT NULL DEFAULT '',
  at         timestamptz NOT NULL DEFAULT now()
);
-- length (days) of the passes counted in day_passes
ALTER TABLE credit_log ADD COLUMN IF NOT EXISTS pass_days integer NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS credit_log_user ON credit_log (user_id, at);

-- Credits bought online (src/payments.js). package = what was bought, as offered then; amount in centavos.
CREATE TABLE IF NOT EXISTS payments (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  package     jsonb NOT NULL,
  amount      integer NOT NULL,
  reference   text NOT NULL,
  checkout_id text NOT NULL UNIQUE,
  status      text NOT NULL DEFAULT 'pending',
  live        boolean NOT NULL DEFAULT false,
  method      text,
  paymongo_payment_id text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  checked_at  timestamptz,
  paid_at     timestamptz
);
CREATE INDEX IF NOT EXISTS payments_user ON payments (user_id, created_at);
CREATE INDEX IF NOT EXISTS payments_pending ON payments (status, created_at);

-- Quizzes that must be taken in Safe Exam Browser (see src/seb.js)
ALTER TABLE quizzes ADD COLUMN IF NOT EXISTS require_seb boolean NOT NULL DEFAULT false;

-- Approved rubrics are used in quizzes; verified = the quiz master checked it one by one (bulk approval leaves it false)
ALTER TABLE questions ADD COLUMN IF NOT EXISTS rubric_verified boolean NOT NULL DEFAULT false;

-- Profile: a nickname (what the site calls you) and a photo. The photo lives in its own table so it isn't loaded with every request;
-- users.avatar_at changes with each new photo, so its address changes and browsers fetch it again.
ALTER TABLE users ADD COLUMN IF NOT EXISTS nickname text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_at timestamptz;
-- Course list for students: listed = shown under "Browse courses"; join_mode = how a student without the code gets in:
-- 'request' (asks, a quiz master approves) or 'open' (joins right away). The join code always works.
ALTER TABLE courses ADD COLUMN IF NOT EXISTS listed boolean NOT NULL DEFAULT true;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS join_mode text NOT NULL DEFAULT 'request';
-- Course picture (shown on Browse courses); image_at changes with each new picture
ALTER TABLE courses ADD COLUMN IF NOT EXISTS image_at timestamptz;
CREATE TABLE IF NOT EXISTS course_images (
  course_id uuid PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  mime      text NOT NULL,
  image     text NOT NULL
);
CREATE TABLE IF NOT EXISTS join_requests (
  course_id  uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'pending',
  message    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (course_id, user_id)
);
CREATE TABLE IF NOT EXISTS avatars (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime    text NOT NULL,
  image   text NOT NULL
);

-- How many credits a try used (bigger quizzes cost more); empty on older tries = 1
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS credits_used integer;

-- Email verification (src/verify.js). Accounts made before it, and by admins, count as verified.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS email_tokens (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- verify | reset (Forgot your password?)
ALTER TABLE email_tokens ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'verify';
CREATE INDEX IF NOT EXISTS email_tokens_user ON email_tokens (user_id, created_at);

-- Messages sent from the public Contact us page (/contact); admins read them in the Messages tab.
-- The owner's email is never shown on the site (owner's decision, Dec 2026).
CREATE TABLE IF NOT EXISTS contact_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  name       text NOT NULL,
  email      text NOT NULL,
  subject    text NOT NULL,
  message    text NOT NULL,
  done       boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contact_messages_created ON contact_messages (created_at DESC);
-- the contact email once shown on the policy pages: no longer used, so it is not kept
DELETE FROM settings WHERE key = 'bizEmail';

-- Storage monitor (src/storage.js): database size, one row a day, written when an admin opens the dashboard
CREATE TABLE IF NOT EXISTS storage_log (
  day      date PRIMARY KEY,
  db_bytes bigint NOT NULL
);
