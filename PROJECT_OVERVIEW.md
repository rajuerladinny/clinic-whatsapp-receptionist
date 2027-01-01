# Project Overview — Clinic WhatsApp AI Receptionist

A short map of the codebase. For setup, features and limitations, see [README.md](README.md).

> **Status:** Development prototype. Use the fictional demo clinic (*Smile Dental Clinic*, id `smile-dental-demo`) until live testing is done.

## What it is

An Express app that answers clinic patients on WhatsApp with Claude, books appointments, sends reminders, and gives clinic staff a dashboard.

- **Patients** chat on WhatsApp in Hindi, Hinglish or English (and Telugu, Tamil, Kannada, Malayalam, Marathi, Bengali or Gujarati where the clinic turns them on), book, confirm and reschedule.
- **Clinic staff** get alerts and a nightly summary on WhatsApp, and use the dashboard to see bookings and take over chats.
- **You (the operator)** add clinics from a JSON file and run one server for all of them.

## Tech stack

| Layer | Technology |
|---|---|
| Web server | Node.js 22, TypeScript (run with tsx), Express 5 |
| AI | Claude Haiku 5.5 via `@anthropic-ai/sdk`, manual tool-use loop, low effort |
| Messaging | WhatsApp Cloud API (Meta), webhook + Graph API |
| Storage | SQLite via better-sqlite3 (WAL mode) |
| Validation | zod (clinic files) |
| Tests / CI | Vitest, GitHub Actions |
| Hosting | Render (blueprint in `render.yaml`) |

## Directory layout

```
clinic-whatsapp-receptionist/
├── src/                  # The app
├── scripts/add-clinic.ts # Add or update a clinic from a JSON file
├── scripts/preflight.ts  # Go-live checks for one clinic (docs/GO-LIVE.md)
├── scripts/add-staff.ts  # Create a dashboard sign-in and print its one-time link
├── scripts/oracle-setup.sh  # Set up an Ubuntu server (Oracle Always Free): Node, HTTPS, service
├── scripts/delete-patient.ts  # Delete one patient's data at a clinic (data deletion requests)
├── scripts/backup.ts     # Take a backup now (npm run backup)
├── scripts/restore-backup.ts # Turn a backup back into a checked database file
├── clinics/              # Clinic files (only the example is committed)
├── tests/                # Vitest suite with fake Claude and fake WhatsApp
├── docs/                 # WhatsApp template wording, screenshots
├── .github/workflows/    # CI
└── render.yaml           # Render deployment
```

## Source files

| File | Purpose |
|---|---|
| `src/index.ts` | Starts the server and the scheduler |
| `src/config.ts` | Environment variables |
| `src/host.ts` | Standby isolation and single-process scheduler lock on the active disk |
| `src/demo-router.ts` | Separate fictional calendar, chat and outbox for each demo session |
| `src/verify-restore.ts` | Temporary restore and source comparison for `npm run verify-restore` |
| `src/server.ts` | Routes: `/webhook`, `/payments/razorpay/<clinic>`, `/dashboard`, `/demo`, `/privacy`, `/data-deletion`, `/health` |
| `src/site.ts` | Public homepage at `/` (product name, features, business contact details from settings) |
| `src/privacy.ts` | Public privacy policy and data deletion pages, written from what the code stores |
| `src/whatsapp.ts` | Sending (Cloud API or in-memory outbox), media download, signature check, webhook parsing (messages, staff echoes, failed deliveries) |
| `src/auth.ts` | Staff sign-ins: accounts, scrypt passwords, one-time setup links, password-reset codes sent on WhatsApp, sessions, wrong-password limits, activity log |
| `src/preflight.ts` | Go-live checks: settings, Meta phone number, webhook subscription, templates, server, Claude key |
| `src/inbox.ts` | Durable webhook intake, duplicate suppression, chat processing and interrupted work |
| `src/notifications.ts` | Queued replies and per-recipient alerts, delivery failures and recovery |
| `src/urgent.ts` | Emergency cues and fixed patient notices in nine languages |
| `src/handler.ts` | One incoming message: buttons, media, pause rules, Claude, hand-overs |
| `src/ai.ts` | System prompt, tool definitions, tool loop, history mapping |
| `src/booking.ts` | Free slots, transactional bookings and rescheduling, cancellations |
| `src/doctors.ts` | One calendar per doctor: each doctor's hours, visit length and leave days (a one-doctor clinic is one calendar built from the clinic's settings) |
| `src/scheduler.ts` | Reminders, Google review requests and nightly summary; calls the follow-ups |
| `src/followups.ts` | Follow-up reminders: choosing the rule, planning when a visit is marked Came, sending on the due day |
| `src/dashboard.ts` | Staff web pages and authenticated rehearsal and pilot routes |
| `src/pilot.ts` and `src/pilot-view.ts` | Supervised pilot controls, staff handling, daily review, scorecard and sign-off |
| `src/rehearsal.ts` and `src/rehearsal-view.ts` | Per-language phone checklist, results, retests and owner export |
| `src/demo.ts` | Demo chat page for sales visits, styled like WhatsApp on a phone: WhatsApp formatting, timestamps, typing indicator, free times as tappable pills |
| `src/db.ts` | SQLite schema and queries |
| `src/clinic.ts` | Clinic file format |
| `src/time.ts` | Clinic-local dates and times |
| `src/backup.ts` | Nightly backups: consistent copy, check, compress, keep the newest; encrypt and upload; restore |
| `src/s3.ts` | S3-compatible upload with AWS Signature Version 4 (no extra package) |
| `src/deposits.ts` | Advance deposits: holding a slot, sending the link, paid notices, releasing unpaid holds, moving a deposit on reschedule |
| `src/razorpay.ts` | Razorpay Payment Links client (swappable `PaymentGateway`) and webhook signature check |
| `src/voice.ts` | Voice notes: Sarvam AI speech-to-text client (swappable `Transcriber`) |
| `src/costs.ts` | Cost counter: records AI tokens, WhatsApp template messages and voice-note seconds; prices them (`RATES`) for the operator-only Costs page |
| `src/i18n.ts` | Languages: finding a patient's language from their script, and every fixed message (reminders, review requests, payment notes...) in each language, with English below |

## Data

| Table | Holds |
|---|---|
| `clinics` | Clinic profile JSON, keyed by id and WhatsApp phone number ID |
| `patients` | One row per clinic and WhatsApp number; name, language, bot pause, last message time |
| `messages` | Chat history (patient, bot, staff, system) |
| `appointments` | Date, time, doctor, status, reminder flags |
| `handovers` | Chats that need staff, open or resolved |
| `inbox` | Events per clinic, with the payload and chat number cleared on completion |
| `notifications` | Pending patient text and staff alert attempts, including provider IDs for failed delivery callbacks |
| `seen_messages` | Legacy WhatsApp duplicate markers retained for upgrades |
| `pilots`, `pilot_incidents` and `pilot_reviews` | Enrollment window, manual comparison totals, pause state, issue closure and daily review |
| `pilot_change_failures` and `pilot_reminders` | Failed changes and reminder outcomes per appointment version |
| `rehearsal_runs` | Installed-clinic preflight counts, settings revision and checklist snapshot |
| `rehearsal_attempts` | Append-only results with staff ID, language, step and server timestamp |
| `summary_recipients` | Nightly summary attempts and provider acceptance for each staff number |
| `summaries_sent` | Older clinic-wide claims kept to avoid duplicate summaries after upgrading |
| `payments` | Advance deposits: appointment, amount, hold end, Razorpay link, status (new, awaiting, paid, expired, cancelled, waived, failed, refund_due) |
| `follow_ups` | One planned follow-up per attended visit: rule, due date, status (pending, sent, accepted, declined, skipped, cancelled, failed) |
| `review_requests` | One row per attended appointment: review request sent, skipped (asked recently) or failed |
| `usage` | Cost counter: one row per counted item (clinic, time, kind such as `ai_input` or `wa_utility`, amount) |
| `password_resets` | At most one live reset code per staff member: code hash, expiry (10 min), wrong tries |
