# Clinic WhatsApp AI Receptionist — MVP

[![CI](https://github.com/rajuerladinny/clinic-whatsapp-receptionist/actions/workflows/ci.yml/badge.svg)](https://github.com/rajuerladinny/clinic-whatsapp-receptionist/actions/workflows/ci.yml)
[![Node.js 22+](https://img.shields.io/badge/node-22%2B-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express](https://img.shields.io/badge/Express-000000.svg?logo=express&logoColor=white)](https://expressjs.com/)
[![AI: Claude Haiku 5.5](https://img.shields.io/badge/AI-Claude%20Haiku%205.5-d97757.svg)](#how-it-works)
[![WhatsApp Cloud API](https://img.shields.io/badge/WhatsApp-Cloud%20API-25D366.svg?logo=whatsapp&logoColor=white)](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform)
[![Languages: Hindi · Hinglish · English](https://img.shields.io/badge/replies-Hindi%20%C2%B7%20Hinglish%20%C2%B7%20English-0b6e4f.svg)](#key-safeguards)
[![Status: prototype](https://img.shields.io/badge/status-prototype-orange.svg)](#important-limitations)

A WhatsApp receptionist for small clinics in India. It replies to patients **24x7 in Hindi, Hinglish or English, and in Telugu, Tamil, Kannada, Malayalam, Marathi, Bengali or Gujarati where the clinic turns them on**, books appointments into the clinic's real timings, reminds patients before their visit, hands anything it can't answer to clinic staff, and sends the doctor a summary every night.

| Clinic dashboard (on the receptionist's phone) | A patient booking on WhatsApp, as staff see it |
|---|---|
| ![Clinic dashboard: today's appointments, chats that need attention](docs/images/dashboard.png) | ![A Hinglish chat where the bot books a 5 PM appointment](docs/images/chat.png) |

### Demo video (SAMPLE)

[![Watch the 1½-minute SAMPLE demo: the Swagatham website and the clinic dashboard](docs/media/swagatham-demo-poster.jpg)](docs/media/swagatham-demo-SAMPLE.mp4)

A 1½-minute walkthrough of the website, staff sign-in, the dashboard, a Telugu chat, running costs and the staff page. Everything in it is fictional: the clinic, patients, numbers and costs. The chat text was written for the video, not produced live by the AI, and nothing was sent on WhatsApp. Click the picture, then **View raw** to download the MP4.

> **Status:** Development prototype. The automated tests use stand-ins for Claude and WhatsApp. It has **not** yet been run against the live Claude API or a live WhatsApp number. Use the fictional demo clinic (*Smile Dental Clinic*) until that is done; [docs/GO-LIVE.md](docs/GO-LIVE.md) is the checklist for the first live test.

**What it does:** Answers questions about timings, fees, address and services from the clinic's own details only, books, reschedules and cancels appointments, sends reminders with Confirm and Reschedule buttons, alerts staff when a person is needed, and sends the doctor a nightly WhatsApp summary. Staff get a mobile web dashboard to see the day's bookings, mark Came or No-show, take over chats and reply.

**Technology:** Node.js 22 · TypeScript · Express · SQLite (better-sqlite3) · Claude Haiku 5.5 via the Anthropic SDK · WhatsApp Cloud API · Render.

**Who it's for:** Single-doctor and two-doctor clinics (dentists, skin, physio, child and eye clinics) where patients already message on WhatsApp and the receptionist is busy or has gone home.

Example clinic: **Smile Dental Clinic** ([clinics/example-clinic.json](clinics/example-clinic.json)). All names and numbers in this repository are fictional.

**▶ Try it without WhatsApp:** set `DEMO_MODE=true` and open `/demo/smile-dental-demo`. The page looks like a WhatsApp chat and runs the real receptionist, but sends nothing to real phones. Use it on sales visits to show doctors how it works.

## How it works

### System overview

Meta sends every WhatsApp message to the app's webhook. The app looks up the clinic by its WhatsApp number, asks Claude for a reply, and Claude uses tools to check free slots and book. A scheduler that runs every minute sends reminders and the nightly summary. Staff sign in to a web dashboard with their own mobile number and password.

```mermaid
flowchart TB
    subgraph Phones["WhatsApp"]
        PT["Patient<br/>Asks, books, confirms"]
        ST["Clinic staff<br/>Alerts, nightly summary,<br/>replies from the Business app"]
    end

    subgraph API["Express app: src/"]
        W["Webhook<br/>server.ts, whatsapp.ts"]
        H["Message handler<br/>handler.ts"]
        AI["Receptionist brain<br/>ai.ts"]
        B["Booking rules<br/>booking.ts"]
        S["Scheduler, every minute<br/>scheduler.ts"]
        D["Staff dashboard<br/>dashboard.ts"]
    end

    M["Meta WhatsApp Cloud API"]
    C["Claude Haiku 5.5<br/>Anthropic API"]
    DB[("SQLite<br/>Clinics, patients, chats,<br/>appointments, hand-overs")]

    PT <--> M
    ST <--> M
    M -->|webhook| W --> H --> AI
    AI <-->|tool calls| C
    AI --> B --> DB
    H --> DB
    S --> DB
    S -->|reminders, summary| M
    H -->|replies, staff alerts| M
    D --> DB
```

| Part | What it does |
|---|---|
| Webhook (`/webhook`) | Verifies the signature and commits the batch to SQLite before HTTP 200. A failed write returns 503. Chats run independently, with urgent texts taking priority and duplicate event IDs ignored per clinic. |
| Receptionist brain | Claude Haiku 5.5 with the clinic's details in its instructions and tools to check free slots, book, list appointments, reschedule, cancel and hand over to staff. |
| Booking rules | Free slots come from the clinic's hours, holidays, slot length and patients per slot, never from the AI's guess. Bookings run in a database transaction so two patients can't take the same slot. |
| Scheduler | Every minute: evening-before and 2-hour reminders, and the nightly summary at the clinic's chosen hour. Temporary send failures retry on the next eligible minute, up to three attempts per reminder or summary recipient. Permanent or exhausted failures appear under Needs attention. |
| Staff dashboard | `/dashboard/<clinic>`: personal sign-in for each owner and staff member, appointments by day, chats that need attention, chat view with Take over, Hand back and Reply, and an activity log of who did what. |
| SQLite | The single source of truth. On Render it lives on a small persistent disk. |

### Flow 1: A patient asks or books

The receptionist answers only from the clinic's details. For bookings it must check real free slots first, then ask for the patient's name, then book.

```mermaid
flowchart TB
    A["Patient message"] --> U{"Emergency cue?"}
    U -- Yes --> S["Fixed 108 reply and urgent staff alert"]
    U -- No --> B{"Is staff handling<br/>this chat?"}
    B -- Yes --> Q["Bot stays quiet<br/>message saved for staff"]
    B -- No --> C["Claude reads the chat<br/>and the clinic's details"]
    C --> D{"What is needed?"}
    D -- Question --> E["Answer from clinic details<br/>same language as patient"]
    D -- Booking --> F["check_available_slots<br/>offer up to 4 times"]
    F --> G["Patient picks a time<br/>and gives a name"]
    G --> H["book_appointment<br/>confirm day, date, time"]
    D -- "Not in clinic details,<br/>wants a person" --> I["handover_to_staff<br/>'Doctor ki team aapko jaldi call karegi'"]
```

### Flow 2: Reminders and confirmations

```mermaid
flowchart TB
    A["Appointment booked"] --> B["Evening before, 7 PM<br/>reminder with Confirm / Reschedule"]
    B --> C["2 hours before<br/>second reminder"]
    B --> D{"Patient wrote in<br/>the last 24 hours?"}
    D -- Yes --> E["Free interactive buttons"]
    D -- No --> F["Approved template<br/>appointment_reminder"]
    E --> G{"Patient taps"}
    F --> G
    G -- Confirm --> H["Marked Confirmed ✅"]
    G -- Reschedule --> I["Claude offers new times,<br/>moves the visit in one transaction"]
```

### Flow 3: Hand-over to staff

```mermaid
flowchart TB
    A["Claude can't answer, patient asks for a person,<br/>complaint, emergency, or a voice note or photo it can't read"] --> B["Hand-over saved<br/>shown under Needs attention"]
    B --> C["staff_alert template to staff phones<br/>with a link to the chat"]
    C --> D{"How staff reply"}
    D -- "Dashboard: Take over" --> E["Bot paused for this chat<br/>staff reply from the dashboard"]
    D -- "WhatsApp Business app<br/>(coexistence)" --> F["Reply seen as an echo<br/>bot steps aside for 12 hours"]
    E --> G["Hand back to bot"]
```

Incoming work resumes on startup. When a booking may already have changed, staff see the interrupted request in the chat and can check it before acting. The app saves patient replies, deposit notices and one alert per staff recipient before sending. It retries explicit temporary staff alert rejections up to three attempts per phone. Staff check ambiguous sends and failed patient replies manually. See the [recovery drill](docs/GO-LIVE.md#recovery-drill).

### Flow 4: Nightly summary for the doctor

At 9 PM clinic time (configurable), each staff phone gets one `daily_summary` message: patients who messaged, new bookings, today's appointments, no-shows, chats that needed the team, tomorrow's count, and the dashboard link.

### Flow 5: Google review request

When staff mark a visit **Came**, the patient gets one short message about 2 hours later asking them to share their experience on Google, with the clinic's review link. It is sent only between 9 AM and 8 PM clinic time, waits while staff are handling the chat, and goes to the same patient at most once every 6 months. Every patient who came is asked, not only happy ones: Google's rules forbid picking who is asked by how they feel. It is off until the clinic file has `reviews.link`.

### Flow 6: Follow-up reminders

When staff mark a visit **Came**, the app plans a follow-up from the clinic's rules: the first rule whose words appear in the booking reason (for example "root canal" gives a root canal review after 7 days), or the clinic's default (for example a 6-month check-up). The day view shows it under the visit, and staff can change or remove it there. On the due day (from 11 AM, configurable) the patient gets one message: "Your 6-month check-up at Smile Dental Clinic is due. Would you like to book a time?" with **Book a time** and **Not now** buttons. **Book a time** hands the chat to the receptionist to offer free slots. It is not sent if the patient has already booked again, waits while staff are handling the chat, and is dropped if it could not go out within 14 days. A later visit replaces the older follow-up, so a patient never gets two.

### Flow 7: Advance deposit (optional)

A clinic can ask for an advance to cut no-shows, paid into its **own Razorpay account**. When the receptionist books a slot, it tells the patient the slot is held (30 minutes by default), and a Razorpay payment link for the advance (for example ₹100, by UPI or card) follows on WhatsApp. When Razorpay reports the payment, the appointment is marked confirmed and the patient gets a receipt message. If it is not paid in time, the slot is released and the patient is told; no reminder goes out for a slot that is only held. A patient who reschedules keeps their advance, and one who cancels after paying raises a staff alert so the clinic decides on a refund in Razorpay (the app never refunds by itself). Staff see "Awaiting ₹100" or "₹100 paid" on the day view and can tap **Skip deposit** for a patient. Bookings too close to their time to hold get no deposit, and if Razorpay cannot make a link the booking is kept without one.

### Key safeguards

- **No medical advice.** The receptionist never diagnoses, names medicines or reads reports. It offers an appointment instead.
- **Emergencies go to 108.** Fixed cues in text and transcribed speech trigger a 108 notice and an urgent staff alert, even during takeover or at the reply limit. Phrase matching can miss emergencies or flag unrelated messages. Review each enabled language with the clinic before use.
- **No guessing.** Anything not in the clinic's details goes to staff. Free slots always come from the booking rules, never from the AI.
- **Patients only touch their own bookings.** Cancel, confirm and reschedule check that the appointment belongs to the WhatsApp number asking.
- **Staff stay in control.** Staff can take over any chat; a reply from the WhatsApp Business app pauses the bot automatically.
- **Failed deliveries are visible.** When WhatsApp reports that a reminder or reply was not delivered, it is logged and noted in the patient's chat on the dashboard.
- **Personal sign-ins.** Each owner and staff member has their own sign-in (scrypt-hashed password, 30-day session cookie that scripts can't read, CSRF checks on every form, 5 wrong tries lock the number for 15 minutes). Staff who forget their password get a 6-digit code on their own WhatsApp (10 minutes, 5 tries, 3 codes an hour; the page answers the same for numbers that are not staff, and the old password keeps working until a new one is chosen). The activity log shows who marked a visit, cancelled, replied or took over a chat. Removing a person or sending them a new sign-in link signs them out everywhere.
- **Verified webhooks.** Messages are accepted only with a valid Meta signature (`X-Hub-Signature-256`). In live mode the app refuses webhooks if the app secret is missing.
- **Voice notes are checked, not trusted.** The receptionist knows a voice-note transcript can be wrong, repeats the name, day and time back before booking, and asks the patient to type when it makes no sense.
- **Payments are verified.** A payment counts only when Razorpay's signed notice arrives (checked with the clinic's webhook secret); a link expires when the hold ends, so a released slot cannot be paid for by accident. Refunds are always the clinic's decision.
- **Backups.** Every night a consistent copy of the database is taken while the app runs, checked, compressed and kept on the disk (last 7). With storage set up, it is also encrypted (AES-256-GCM) and uploaded, so patient data never leaves the server unencrypted. `/health` shows whether the last backup worked.
- **Cost guard.** At most 30 AI replies and 10 voice notes per patient per hour (configurable). Reminders use free buttons when WhatsApp's 24-hour window is open.
- **Safe failure.** On AI failure the app queues a callback message with emergency guidance and alerts staff. During a WhatsApp outage, staff must monitor **Needs attention** and call patients directly.

For a file-by-file map of the code, see [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md).

## Roadmap

- [x] 24x7 replies in Hindi, Hinglish and English from the clinic's details
- [x] Booking, rescheduling and cancelling against real clinic hours
- [x] Evening-before and 2-hour reminders with Confirm and Reschedule
- [x] Hand-over to staff, including WhatsApp Business app coexistence
- [x] Nightly summary for the doctor
- [x] Mobile staff dashboard and WhatsApp-style demo page
- [x] Render blueprint and CI tests
- [x] Personal staff sign-ins with an activity log, instead of a shared dashboard link
- [x] Google review request after a visit
- [x] Follow-up reminders ("your 6-month check-up is due")
- [x] Advance deposit through the clinic's own Razorpay account, with slots held until paid
- [x] Nightly backups: local copies, plus an encrypted off-site copy (Cloudflare R2 or Amazon S3)
- [x] Voice notes understood in Hindi, Hinglish, English and 20 other Indian languages (Sarvam AI)
- [x] Staff reset a forgotten password themselves with a code on WhatsApp
- [ ] First run against the live Claude API and a Meta test number
- [x] Replies and automatic messages in Telugu, Tamil, Kannada, Malayalam, Marathi, Bengali and Gujarati (per clinic)
- [x] Separate calendar for each doctor: own hours, visit length and leave days

## Features

- Patient chat on WhatsApp in the patient's own language and script
- Real-slot booking: clinic hours per weekday, holidays, slot length, patients per slot, booking window, 30-minute minimum notice
- One booking per patient name per day per doctor on the same WhatsApp number. Rescheduling updates the visit in place, keeps paid deposits and resets reminders. If a deposit link is pending, ask staff for help before changing the visit.
- A reminder counts as sent once the provider accepts it. If WhatsApp later reports a delivery failure, staff see it in the patient chat and under Needs attention. Buttons for superseded times are ignored.
- Invalid dates are rejected. When a visit’s stored time and timestamp disagree, the dashboard shows both under Needs attention. The scheduler skips its reminders and both slots stay reserved for staff review.
- Reminders with buttons; templates used only when WhatsApp requires them
- Google review request after a visit marked Came, at most once every 6 months per patient
- Optional advance deposit by Razorpay payment link: slot held until paid, released if not, deposit kept on reschedule, Skip deposit on the dashboard
- Follow-up reminders from per-clinic rules, with Book a time / Not now buttons; staff can change or remove each one
- Hand-over kinds: unanswered, patient request, urgent, complaint
- Voice notes turned into text with Sarvam AI and answered like typed messages; staff see them as `[Voice note] ...` in the chat
- Photos and documents (and voice notes that can't be understood): polite "please type" reply plus a staff alert
- Staff dashboard: day view with Prev / Today / Next, Came / No-show / Cancel, chats needing attention, chat view, Take over, Hand back, Reply
- Regional languages: each clinic chooses its languages; the receptionist replies in the patient's language (from their script, their voice note or what they ask for), and reminders, review requests, follow-ups and payment messages go out in that language with English below; staff can change a patient's language on the chat page
- Clinics with several doctors: each doctor has their own calendar (hours, visit length, leave days); the receptionist asks which doctor or suggests one by speciality, reminders name the doctor, and the day view can show one doctor's day
- Staff sign-ins: owners add and remove people from the **Staff** page and send each one a sign-in link on WhatsApp; Forgot password? sends a reset code to the staff member's WhatsApp; activity log of who did what
- Cost counter for you, the operator: a **Costs** page shows what each clinic costs to run this month (AI, WhatsApp templates, voice notes, server share), per booking and projected for the month; clinic staff never see it
- Many clinics in one app; each clinic is matched by its WhatsApp phone number ID
- Demo page for sales visits that looks like a WhatsApp chat on a phone (bold text, timestamps, typing indicator, free times as tappable pills) and never sends real messages

## Run the demo

Requires Node.js 22+.

```bash
npm install
cp .env.example .env          # set DEMO_MODE=true and ANTHROPIC_API_KEY. Leave WHATSAPP_TOKEN empty.
node --env-file=.env --import tsx src/index.ts
```

Open http://localhost:3000/demo/smile-dental-demo and use fictional details only. The demo is disabled by default. It loads the bundled example directly and keeps each browser session in memory for 30 minutes of inactivity. The AI service can process the chat. Demo visits never reach the clinic dashboard, WhatsApp sender, payment gateway, backups or scheduler.

### Preparing a pilot host

Follow [the host cutover and rollback checklist](docs/HOST-CUTOVER.md). Set `STANDBY_MODE=true` while preparing an inactive host. Only health and policy pages respond. Run `npm run verify-restore -- <backup-file>` against a quiet source before switching hosts. This restores a temporary copy and compares the schema and rows. Keep one scheduler active across all hosts.

### Deploy on Render

**Free option:** Oracle Cloud Always Free, with `scripts/oracle-setup.sh` (Node, automatic HTTPS, auto-restart). Step by step: [docs/ORACLE.md](docs/ORACLE.md).

`render.yaml` sets up a Starter web service in Singapore with a 1 GB disk for the database. On Render: **New → Blueprint →** this repository, then fill in `ANTHROPIC_API_KEY` and `PUBLIC_BASE_URL`. Add clinics from Render's **Shell** tab with `npm run add-clinic -- clinics/<file>.json`.

## Add a clinic

1. Copy `clinics/example-clinic.json` to `clinics/<clinic-id>.json` and fill it in from the clinic's one-page form: name, doctor, address and map link, fees, services, FAQs, hours per weekday, holidays, slot length, staff phones. For more than one doctor, add a `doctors` list (see docs/GO-LIVE.md).
2. Set `phoneNumberId` to the clinic's WhatsApp **phone number ID** from Meta (not the phone number) and `dashboardKey` to a long random value (`openssl rand -hex 16`).
3. Run `npm run add-clinic -- clinics/<clinic-id>.json`. Run it again after any change.
4. Create the owner's dashboard sign-in: `npm run add-staff -- <clinic-id> <mobile> "<name>" --owner`. It prints a one-time link (valid 3 days) where they choose a password. The owner then adds the rest of the staff from the dashboard's **Staff** page, and can send each person their link on WhatsApp.

Real clinic files are ignored by git because they hold the dashboard key. The key opens the dashboard only until the first person sets a password; from then on everyone signs in, and links in WhatsApp alerts no longer carry the key.

## Going live on WhatsApp

1. In Meta's developer dashboard, create a Business app with the WhatsApp product. Start with Meta's free test number.
2. Create a permanent System User token with `whatsapp_business_messaging` and `whatsapp_business_management`, and set `WHATSAPP_TOKEN` and `WHATSAPP_APP_SECRET` on Render.
3. Webhook URL: `https://<your-app>/webhook`, verify token: the value of `WHATSAPP_VERIFY_TOKEN`. Subscribe to `messages`, and to `smb_message_echoes` for clinics using the WhatsApp Business app (coexistence).
4. Submit the three Utility templates (plus `follow_up_reminder` if the clinic uses follow-ups, `review_request` for Google review requests, and the `staff_login_code` Authentication template so staff can reset a forgotten password) in [docs/whatsapp-templates.md](docs/whatsapp-templates.md).
5. Add an Indian payment method in Meta so billing is in rupees (required for India from 1 January 2027).
6. Run `npm run preflight -- <clinic-id>`. It checks the settings, the token and phone number ID, the webhook subscription, the templates and the Claude key, without sending anything.
7. Start a [controlled phone rehearsal](docs/GO-LIVE.md#phone-rehearsal) with `npm run preflight -- <clinic-id> --rehearsal` on the installed host. Personal sign-ins have a **Rehearsal** tab. Use two consenting testers and fictional details. Record each result in every enabled language. The owner can download the attempt history for review.

After a successful rehearsal, an owner can start a [14-day supervised pilot](docs/GO-LIVE.md#supervised-pilot). The **Pilot** tab tracks daily outcomes and critical incidents. Staff can pause automation. The pilot ends in staff handling and requires clinic sign-off. See the [milestone tracker](docs/STATUS.md#milestone-tracker) for remaining live checks.

**Using a provider (BSP) instead of Meta directly:** if it speaks the Cloud API format, point `WHATSAPP_API_BASE` at it. Otherwise only `src/whatsapp.ts` needs a new adapter.

## Verify

```bash
npm test            # Covers booking, doctor calendars, languages, conversation flow, deposits, backups, voice notes, reminders, summary, review requests, follow-ups, webhook, dashboard, staff sign-ins, password reset, demo, go-live checks
npm run typecheck
npm run rehearsal:check  # Offline rehearsal with simulated services and temporary databases
```

Tests use a fake Claude that plays back scripted tool calls and a fake WhatsApp outbox, so no keys or network are needed. CI runs both on every push.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | | Claude API key |
| `AI_MODEL` | `claude-haiku-5-5` | Model for replies |
| `AI_MAX_REPLIES_PER_PATIENT_PER_HOUR` | `30` | Cost guard |
| `WHATSAPP_TOKEN` | empty (demo mode) | Cloud API access token |
| `WHATSAPP_APP_SECRET` | | Checks Meta's webhook signature |
| `WHATSAPP_VERIFY_TOKEN` | `change-me` | Webhook verification word |
| `WHATSAPP_API_BASE` | `https://graph.facebook.com/v24.0` | Meta or a compatible provider |
| `PUBLIC_BASE_URL` | `http://localhost:3000` | Used in dashboard links sent to staff |
| `OPERATOR_NAME` | (empty) | Business that runs the service, named on `/privacy` and `/data-deletion` |
| `PRIVACY_EMAIL` | (empty) | Where patients send privacy questions and deletion requests |
| `PRODUCT_NAME` | `Swagatham` | Product name on the homepage |
| `BUSINESS_ADDRESS`, `BUSINESS_PHONE` | (empty) | Shown on the homepage; must match the business's documents for Meta verification |
| `CONTACT_EMAIL` | `PRIVACY_EMAIL` | Contact email on the homepage |
| `SITE_DEMO_CLINIC` | (empty) | Use `smile-dental-demo` to link the enabled demo from the homepage |
| `DATABASE_PATH` | `./data/receptionist.db` | SQLite file |
| `DEMO_MODE` | `false` | Turns on the isolated `/demo/smile-dental-demo` page |
| `STANDBY_MODE` | `false` | Set to `true` on the inactive host. New Oracle installs start in standby |
| `HOSTING_PROVIDER` | (empty) | Public name of the actual host for the privacy page |
| `BACKUP_S3_RETENTION_DAYS` | (empty) | Expiry policy verified separately on the off-site storage bucket |
| `BACKUP_HOUR`, `BACKUP_TIMEZONE`, `BACKUP_KEEP` | `3`, `Asia/Kolkata`, `7` | When the nightly backup runs, and how many local copies to keep |
| `BACKUP_S3_URL`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_PREFIX` | empty (local only), `auto`, , , `receptionist` | Off-site backup storage (S3-compatible: Cloudflare R2, Amazon S3) |
| `BACKUP_ENCRYPTION_KEY` | empty | 64 hex characters; required for off-site backups. Keep a copy safe: without it backups cannot be read |
| `SARVAM_API_KEY` | empty (voice notes off) | Sarvam AI key for turning voice notes into text |
| `SARVAM_STT_MODE` | `codemix` | Sarvam output style: `codemix` (English words in English), `transcribe`, `translit` (all in English letters) |
| `VOICE_MAX_PER_PATIENT_PER_HOUR` | `10` | Cost guard for voice notes |
| `OPERATOR_PHONES` | empty (Costs page hidden) | Your phone number(s), with country code, comma-separated: who sees the **Costs** page |
| `USD_TO_INR` | `88` | Rupees per dollar for AI and server prices on the Costs page |

Per-clinic settings (reminder hour, summary hour, bot pause after staff reply, Google review link and timing, follow-up rules, deposit amount and Razorpay keys, template names) live in the clinic file.

## Running costs

The dashboard's **Costs** page (for the numbers in `OPERATOR_PHONES`) counts real usage and
prices it; the prices it uses are in `src/costs.ts` (`RATES`), checked on 22 Dec 2026.

| Item | Estimate |
|---|---|
| Claude Haiku 5.5 | $0.10 per million input tokens, $0.50 per million output tokens; roughly ₹1 per booking chat |
| WhatsApp replies to patients (service) | free when the patient wrote within the last 24 hours |
| WhatsApp reminders and staff alerts (utility templates) | about ₹0.115 each plus 18% GST, free when sent as buttons inside the 24-hour window |
| Off-site backups (Cloudflare R2) | a nightly copy of a small database fits in R2's free allowance; see Cloudflare's R2 pricing |
| Razorpay (advance deposits) | Razorpay's fee on each payment, paid by the clinic from its own account; see Razorpay's pricing |
| Sarvam AI speech-to-text | billed by Sarvam for the audio sent; check sarvam.ai pricing before quoting clinics |
| WhatsApp follow-up reminders | free inside the 24-hour window; otherwise one template message (Meta may price it as Marketing) |
| WhatsApp review requests | free inside the 24-hour window; otherwise one template message (Meta may price it as Marketing) |
| Render Starter + 1 GB disk | about $7.25 a month, shared by all clinics |

## Important limitations

**Prototype; do not switch on for a paying clinic until tested live.** Not yet run against the live Claude API or a real WhatsApp number. Self-service password reset needs the `staff_login_code` Authentication template approved by Meta; until then, forgotten passwords go through the clinic owner. SQLite on one server suits tens of clinics, not hundreds; backups run nightly, but the off-site copy needs a storage bucket set up (see GO-LIVE). Deposit refunds are done by the clinic in Razorpay, not by the app. The regional-language messages were written for this app and need one read-through by a native speaker before a clinic turns a language on; staff pages are in English only. With several doctors, every staff sign-in sees all doctors' calendars, and the nightly summary covers the whole clinic, not each doctor. Voice notes longer than about 30 seconds are not understood (Sarvam's quick API limit), and photos are not understood at all. Voice notes are sent to Sarvam AI to be turned into text; a clinic can turn this off with `"voiceNotes": false`. Reminder and summary times assume the server clock is correct. The bot does not store medical records, and should not be given any.

## Next steps

1. Run the isolated demo on a test host with fictional data.
2. Connect a Meta test number and chat from your own phone.
3. Get the templates approved (three, plus one each for follow-ups and Google review requests).
4. Onboard the first clinic and watch the first week of chats closely.
