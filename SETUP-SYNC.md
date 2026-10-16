# Cloud Sync — setup

Four steps, about ten minutes. Nothing in the extension changes until you finish
them: signed out, everything works exactly as it did before.

## 1. Create the Supabase project

Sign up at supabase.com and create a project. Free tier is enough — your whole
sync payload is around 1.5 MB against a 500 MB allowance.

Note: free projects can pause after about a week of inactivity. Normal use pings
the API often enough that this rarely fires, but if you take a long break the
first sync back will fail until you unpause from the dashboard.

## 2. Run the schema

Open the project's **SQL Editor**, paste the whole of `schema.sql`, and run it.

It creates five tables — `profiles`, `jobs`, `usage_log`, `secure_blobs`,
`crypto_meta` — each with row-level security enabled and a policy restricting
rows to `auth.uid() = user_id`. That policy is the actual security boundary, so
don't skip or edit it.

## 3. Connect the extension

Reload the extension at `chrome://extensions`, then open **Settings → Cloud Sync**.

From Supabase **Settings → API**, copy:

- **Project URL** → the URL field
- **anon / public** key → the anon key field

The anon key ships inside the extension bundle. That is by design and not a leak:
it identifies the project, it grants nothing. RLS is what protects your rows.

**Never paste the `service_role` key.** It bypasses RLS entirely.

## 4. Sign in

Create an account with email and password. The first sync:

1. Takes a full local backup first (`preSyncBackup_*`, plus a downloadable JSON).
2. Uploads your existing settings, profile and job tracker as the seed.
3. Starts syncing every 15 minutes.

On a second browser, sign in with the same account and everything populates.

### Optional: Google sign-in

Copy the redirect URL shown on the Cloud Sync panel into Supabase →
**Authentication → URL Configuration → Redirect URLs**, then enable the Google
provider. Worth adding only after email sign-in is working.

## 5. Turn on encryption

Sensitive fields do not sync until you set a passphrase:

`ssn` · `dateOfBirth` · `driversLicenseNumber` · `driversLicenseExpiry` ·
`gender` · `ethnicity` · `race` · `veteranStatus` · `disabilityStatus` ·
`felonyRecord` · `felonyDetails` · benefits flags · `resume` · `baseResumeTex` ·
`pdfBase64` · `tailoredHistory`

These are AES-GCM encrypted on the device under a key derived from your
passphrase (PBKDF2-SHA256, 600,000 iterations). The server stores ciphertext it
cannot read and cannot test guesses against.

Use a passphrase **different from your account password**, because the account
password reaches the server and this one must not.

**Setup shows a recovery code once.** Write it down somewhere outside the
browser. If you lose both the passphrase and the code, the encrypted tier is
gone — nobody can reset it, including Supabase.

On each new browser you enter the passphrase once per session to unlock.

---

## What does not sync, and why

**API keys** — `apiKey`, `geminiKey`, `groqKey`, `cerebrasKey`, `openrouterKey`,
`deepseekKey`, and the Gmail credentials. These are billing credentials. A
device-local key has a blast radius of one device; a synced key has a blast
radius of your whole account, and you find out on the invoice. Enter them once
per browser.

**Caches and scratch** — `compileCache`, `jobScanState`, the `last*` working
values. Derived data that regenerates itself.

**Autopilot runtime** — `autopilotState`, `autopilotLog`, `jobQueue`. A synced
work queue would have two devices auto-applying to the same posting.

## Storage layout

`chrome.storage.local` stays the source of truth for every read. No UI code
awaits the network, so the extension is fully functional offline, signed out, or
with the project paused. Writes go local first and mark their group dirty; a
background alarm drains the queue. **A failed sync never loses a local write** —
the group stays dirty and retries.

## If something goes wrong

- **Settings → Cloud Sync → Download backup** gives you the pre-sync snapshot as
  JSON at any time.
- **Sign out** leaves every local file untouched. It is not a delete.
- **Sync automatically** can be switched off without signing out.
