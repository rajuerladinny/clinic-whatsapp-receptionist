# Going live: the first pilot clinic

A step-by-step checklist for the first real test: first your own phone on Meta's free test
number, then one friendly clinic for two weeks. Do the steps in order. `npm run preflight`
checks most of them for you.

## 1. Before you start

- [ ] Complete the [host cutover checks](HOST-CUTOVER.md) on Render or Oracle. Confirm one active scheduler.
- [ ] You have a Claude API key from platform.claude.com (Settings > API keys).
- [ ] You have a Meta Business account and a Meta developer app with the **WhatsApp** product.
- [ ] The clinic agrees to a two-week trial, and you have filled in their clinic file
      (copy `clinics/example-clinic.json`). Ask the doctor to check every fee, timing and FAQ:
      the bot only knows what is in this file.

## 2. Meta setup

1. **Start with Meta's free test number.** In the app dashboard, WhatsApp > API Setup, add
   your own phone as a test recipient. Move to the clinic's real number only after step 5.
2. **Permanent token.** In Business Settings > System users, create a system user, give it
   the app and the WhatsApp account, and generate a token with `whatsapp_business_messaging`
   and `whatsapp_business_management`. The temporary token on the API Setup page expires in
   24 hours, so don't use it.
3. **IDs.** From WhatsApp > API Setup, copy the **Phone number ID** into the clinic file as
   `phoneNumberId`, and the **WhatsApp Business Account ID** as `businessAccountId`.
4. **Webhook.** WhatsApp > Configuration: callback URL `https://<your-app>/webhook`, verify
   token = the server's `WHATSAPP_VERIFY_TOKEN`. Subscribe to the `messages` field, and to
   `smb_message_echoes` if the clinic also uses the WhatsApp Business app on its phone.
5. **Templates.** Submit the three Utility templates in
   [whatsapp-templates.md](whatsapp-templates.md). Approval usually takes minutes to a day.
   The app sends exactly 3, 3 and 8 values and 2 quick-reply buttons on the reminder;
   preflight checks the approved versions match.
6. **Billing.** Add a payment method in Meta (an Indian one, so billing is in rupees).
   Templates to patients cost money outside the 24-hour chat window; replies inside it are free.
7. **Publish the app.** An unpublished app gets no real messages, not even from you. In App
   settings > Basic, set the Privacy Policy URL to `https://<your-app>/privacy` and the user
   data deletion URL to `https://<your-app>/data-deletion` (set `OPERATOR_NAME` and
   `PRIVACY_EMAIL` first), add an app icon and a category, then publish from the Publish page.
   Read both pages first: they are published in your name.

**Data deletion requests.** Run `npm run delete-patient -- <clinic-id> <number>` in Render's
Shell to see what is stored, then again with `--yes` to delete it. The pages promise this
within 30 days. Keep a private record for later restore checks. Local backups rotate by copy
count. Off-site expiry follows the bucket lifecycle rule.

## 3. Server settings (Render > Environment)

Add these on Render. Don't paste them in chat or commit them to the repository.

| Setting | Value |
|---|---|
| `WHATSAPP_TOKEN` | the system user token |
| `WHATSAPP_APP_SECRET` | App settings > Basic > App secret |
| `WHATSAPP_VERIFY_TOKEN` | a long random word (Render can generate it) |
| `ANTHROPIC_API_KEY` | your Claude key |
| `PUBLIC_BASE_URL` | `https://<your-app>.onrender.com` |
| `OPERATOR_NAME` | your business name, shown on the privacy pages |
| `PRIVACY_EMAIL` | an email you read, for privacy questions and deletion requests |
| `SARVAM_API_KEY` | your Sarvam AI key (sign up at sarvam.ai), so voice notes are understood. Optional |
| `OPERATOR_PHONES` | your own mobile with country code (e.g. `919800011111`), so the dashboard shows you a **Costs** page. Clinic staff never see it |
| `DEMO_MODE` | `false` before the pilot |
| `STANDBY_MODE` | `false` on the active host, `true` while preparing a replacement |
| `HOSTING_PROVIDER` | actual provider displayed on the privacy page |
| `BACKUP_S3_RETENTION_DAYS` | if off-site backups are on, the verified bucket expiry in days |

Then, from Render's **Shell** tab, load the clinic and create the owner's dashboard sign-in:

```bash
npm run add-clinic -- clinics/<clinic>.json
npm run add-staff -- <clinic-id> <doctor's mobile> "Dr Name" --owner
```

`add-staff` prints a one-time link (valid 3 days). The doctor opens it on their phone and
chooses a password. From then on the shared dashboard link stops working, and the doctor adds
the receptionist and other staff from the dashboard's **Staff** page (a **Send on WhatsApp**
button sends each person their link). If someone forgets their password, they tap
**Forgot password?** on the sign-in page and get a 6-digit code on their own WhatsApp (this
needs the `staff_login_code` template, see docs/whatsapp-templates.md); choosing a new password
signs them out of every other phone. If someone loses their phone, or the code template is not
approved yet, the owner taps **New sign-in link** for them: the old password and sign-ins stop at once.

## 4. Run the checks

Use the active host shell with the installed clinic database and the same environment as the server.

```bash
npm run preflight -- <clinic-id>
```

It checks the settings, that Meta accepts the token and phone number ID, that an app is
subscribed to the WhatsApp account, that
all the templates are approved and match what the app sends, that the server is live with
the same verify token, and that the Claude key works for the configured model. It spends no
Claude tokens and sends nothing.

The checks also require an owner with a password, the public demo switched off, a running
scheduler and matching public policies. When it says "Ready for a controlled test", send
one real staff alert to your own phone:

```bash
npm run preflight -- <clinic-id> --send-test=91XXXXXXXXXX
```

## 5. Test from controlled phones

### Phone rehearsal

**Developer check.** Run `npm run rehearsal:check` locally. It uses simulated services, a test clock and temporary databases. It exercises the booking journey, competing requests, handover, reminders, urgent fallback, access checks and recovery. This command cannot confirm translation quality, actual WhatsApp delivery or a live business account. It leaves the installed checklist untouched.

**Operator setup.** Arrange two consenting testers and an assigned staff member with a personal dashboard sign-in. Use fictional patient details, a staging account with test recipients and a copy of the approved clinic profile. Never interrupt a live clinic to simulate an outage. Start the updated server once to create the rehearsal tables. On that host, run

```bash
npm run preflight -- <clinic-id> --rehearsal
```

- This command runs the normal checks and records a fresh checklist, preflight timestamp and warning and failure counts. It sends no messages. Do not combine it with `--send-test`. File-only, public demo and standby checks cannot start a rehearsal.
- Set the clinic's `businessAccountId` so template checks can run. Resolve failures and rerun the command. Review the warnings in the terminal with the receptionist. Provider responses, credentials and phone numbers stay out of rehearsal records.
- Each flagged invocation starts a new run. Use ordinary `npm run preflight -- <clinic-id>` for read-only diagnostics. A reinstalled clinic profile, changed host origin, voice service availability or changed checklist requires a fresh run. Rerun checks after changing credentials, templates or the deployed service.

**Receptionist workflow.** Open **Rehearsal** on the dashboard. Select a language and confirm consent, app, number and clinic in the setup step. A subscription check alone cannot establish which app handles a message. Verify the exchange from a phone and check the matching dashboard conversation.

1. Follow the cards for that language. Check both phones, dashboard state and alert recipients. Use **Pass** only after observing the expected result. Record **Fail** for a wrong result and **Blocked** if the test cannot run. These buttons only record observations.
2. Plan for the nightly summary and a reminder more than 24 hours after the last inbound message. Book far enough ahead and leave the conversation idle. For a busy slot, reserve all but one place and ask both testers to request the last place at the same time.
3. Verify failed sends in staging and complete the [recovery drill](#recovery-drill). Restore an older backup in isolation, apply the fictional deletion again, and confirm that the deleted data stays absent before reconnecting anything. Follow the [host checklist](HOST-CUTOVER.md). Never start a scheduler on a restored test copy.
4. Test each enabled optional feature separately, using Razorpay test mode for deposits. Disable features that have not passed their own checks. Repeat the checklist for each language. The most recent attempt determines progress. Tap an attempt count to see prior results. Refresh stale tabs before recording a retest.
5. An owner can select **Download history (JSON)** for all runs at this clinic. Staff IDs and server timestamps identify who recorded each result and when. Store the report privately. No automated test marks a phone step as passed.

**Stop and review** any wrong-patient action, duplicate booking, missed urgent escalation or unexplained data loss. Keep staff in control until resolved. All steps must pass in all launch languages and the clinic lead must review the results before the pilot. Completing a checklist never enables live traffic.

### Device checks

Message the clinic number and check each of these. Watch the dashboard and the active host log while you do.

- [ ] "Hi" in English, "namaste" in Hindi (Devanagari) and "kal appointment milega?" in Hinglish get replies in the same language.
- [ ] Fees, timings, address and an FAQ answer match the clinic file exactly.
- [ ] A question the file doesn't answer ("do you take insurance?") is not guessed: you get "the team will call you" and a staff alert arrives.
- [ ] Book for tomorrow, give a name, and see it on the dashboard.
- [ ] Ask to move it, then cancel it. The dashboard follows.
- [ ] "Chest pain" gets the 108 / hospital message and an URGENT staff alert, and the bot goes quiet in that chat.
- [ ] Asking for medicine advice is politely refused.
- [ ] A short voice note in Hindi ("kal subah appointment chahiye") gets a proper answer, and
      the dashboard chat shows it as `[Voice note] ...`. A voice note longer than about 30 seconds
      gets the "send a shorter one or type" reply and a staff alert. (Without `SARVAM_API_KEY`,
      every voice note gets the "please type" reply and a staff alert.)
- [ ] Take over a chat on the dashboard, reply from there, then hand it back. The **Staff** page's activity log shows your name on each step.
- [ ] Book a slot 3+ hours ahead and check the reminder arrives with Confirm and Reschedule. Tap Confirm.
- [ ] The nightly summary arrives at `dailySummaryHour`.

### Recovery drill

Use a disposable clinic and test phones. Assign a staff member to watch **Needs attention** throughout the shift. A WhatsApp outage can prevent both the patient notice and every staff alert from arriving.

- [ ] Run `npm test -- tests/recovery.test.ts tests/server.test.ts tests/deposits.test.ts` locally. These tests use fictional requests and simulated providers. Check restart, duplicate delivery, interrupted work, storage failure and signed payment handling.
- [ ] Have the clinic lead and fluent speakers review the emergency cues and wording in `src/urgent.ts`. Try local scripts, common spellings, voice notes, and ordinary requests. Record phrases that are missed or trigger a false alarm. Phrase matching is limited and depends on transcription quality.
- [ ] With AI unavailable, send a fictional emergency in each enabled language, including while staff have taken over. Verify the 108 notice, the urgent dashboard entry and receipt by each assigned staff phone. Confirm takeover is preserved. Never call an emergency service as part of a test.
- [ ] Simulate one rejected alert on a test account. Find the affected chat, staff number ending, attempt count and retry status. Contact the assigned staff member by another channel immediately. Temporary provider rejections get up to three attempts, a minute apart. Acceptance alone does not prove delivery. A later failure with a matching WhatsApp message ID also appears here.
- [ ] Check WhatsApp before repeating an uncertain send. Replies waiting over five minutes require manual follow-up. For **Processing interrupted**, check the original chat, calendar and payment status before making changes. Use **Open chat** and **Mark issues done** after following up on all open issues for that patient. This stops pending staff retries for the chat.
- [ ] If deposits are enabled, use a Razorpay test link. Repeat the same signed paid event and verify one confirmation and one receipt. Investigate repeated HTTP 503 responses for an unmatched payment link or a database write failure.

Record the date, clinic lead, test language, elapsed time, expected and actual results, and any unresolved failures. Keep patient data out of drill notes. Obtain clinic approval before switching on live traffic.

## 6. Switch on the clinic

1. Add the clinic's real number to the same WhatsApp account (or move it there with
   coexistence, so staff keep using the Business app), update `phoneNumberId`, run
   `add-clinic` and `preflight` again.
2. Optional but worth it: turn on Google review requests. In the clinic's Google Business
   Profile, choose **Ask for reviews** (or **Get more reviews**) and copy the link. Put it in
   the clinic file as `"reviews": { "link": "https://g.page/r/.../review" }`, submit the
   `review_request` template, and run `add-clinic` again. From then on, every patient
   marked **Came** on the dashboard gets one message about 2 hours later (9 AM to 8 PM only),
   at most once every 6 months. Staff must mark visits for this to work.
3. Set the follow-up rules with the doctor. Ask which visits need a follow-up and after how
   long, and which words in the booking reason mean that visit. For example:
   ```json
   "followUps": {
     "rules": [
       { "name": "root canal review", "afterDays": 7, "match": ["root canal", "rct"] },
       { "name": "6-month check-up", "afterDays": 180, "match": ["cleaning", "check-up"] }
     ],
     "defaultRule": "6-month check-up"
   }
   ```
   Leave out `defaultRule` if visits that match no rule should get no follow-up. The `name`
   is shown to the patient ("your root canal review is due"), so write it in plain words.
   Submit the `follow_up_reminder` template and run `add-clinic` again. Staff can change or
   remove any follow-up on the day view after marking a visit **Came**.
4. Optional: advance deposits. Agree the amount and refund rule with the doctor (for example
   ₹100, adjusted in the fee, refunded if cancelled a day before). The clinic needs its own
   Razorpay account (KYC done). In the Razorpay Dashboard:
   - **Account & Settings > API keys**: generate a key. Use **Test mode** keys first.
   - **Account & Settings > Webhooks**: add `https://<your-app>.onrender.com/payments/razorpay/<clinic-id>`,
     choose a secret, and tick the event **payment_link.paid**.

   Put them in the clinic file (never in chat or the repository):
   ```json
   "payments": {
     "depositRupees": 100,
     "holdMinutes": 30,
     "note": "It is adjusted in your fee. Cancel a day before for a refund.",
     "razorpayKeyId": "rzp_test_...", "razorpayKeySecret": "...", "razorpayWebhookSecret": "..."
   }
   ```
   Run `add-clinic` and `preflight` (it checks the keys with Razorpay and prints the webhook
   URL). Book from your phone, pay with Razorpay's test UPI or card, and check the appointment
   shows "₹100 paid" and you get the receipt message. Then switch to Live mode keys.
5. More than one doctor? Give each their own calendar. Ask each doctor which days and times
   they see patients, how long a visit is, and any leave days already planned. Then add:
   ```json
   "doctors": [
     { "id": "priya", "name": "Dr. Priya Sharma", "speciality": "Dentist" },
     { "id": "arjun", "name": "Dr. Arjun Rao", "speciality": "Orthodontist (braces)",
       "slotMinutes": 20, "daysOff": ["2027-01-04"],
       "hours": { "mon": [], "tue": [["17:00", "19:00"]], "wed": [], "thu": [["17:00", "19:00"]],
                  "fri": [], "sat": [], "sun": [] } }
   ]
   ```
   A doctor without `hours`, `slotMinutes` or `patientsPerSlot` uses the clinic's. The clinic's
   `holidays` close every calendar; `daysOff` is one doctor's leave. List the clinic's original
   doctor first: appointments booked before this change stay in their calendar. Keep each `id`
   the same for good (it is stored on every booking); rename freely with `name`. Run
   `add-clinic` and `preflight` (it lists each doctor's days). The receptionist then asks which
   doctor the patient wants, or suggests one by speciality, reminders name the doctor, and the
   day view gets a row of doctor buttons to see one doctor's day.
6. Languages. Ask which languages the clinic's patients write in. The default is Hindi
   (Hinglish) and English. For a clinic in, say, Hyderabad:
   ```json
   "languages": ["te", "en", "hi"]
   ```
   The first is used when a patient's language is not known yet or not on the list. Codes:
   `en`, `hi`, `te` Telugu, `ta` Tamil, `kn` Kannada, `ml` Malayalam, `mr` Marathi, `bn` Bengali,
   `gu` Gujarati. The receptionist replies in the patient's language (taken from the script they
   write in, their voice note, or what they ask for), and reminders, review requests, follow-ups
   and payment messages go out in it with English below. Staff can change a patient's language
   on the chat page.

   **Before switching a regional language on, have a native speaker read its messages once**
   (the `te`, `ta`, ... blocks in `src/i18n.ts`, about a dozen short lines each) and send any
   fixes; they were written for this app and have not been checked by a native speaker yet.
   For reminders after the 24-hour window, submit the patient templates in that language too
   (docs/whatsapp-templates.md) and list them in `templates.languages`. Preflight warns about
   both.
7. Add each staff member from the **Staff** page, and show them how to sign in and take over a chat.
8. For the first week, read every chat on the dashboard each evening. Note wrong or weak
   answers and fix the clinic file (FAQ, notes), then run `add-clinic` again.

**To pause the entire service**, set `STANDBY_MODE=true` and restart it. The dashboard
and webhooks return 503, and automated reminders and backups stop. Arrange staff coverage
and check for queued messages before resuming.

## Backups (do this before the first real clinic)

The app backs up its database every night at 3 AM India time (`BACKUP_HOUR`), keeping the last 7
copies next to the database. Those copies are on the same disk, so they do not help if the disk
is lost. Set up an off-site copy too:

1. Create a bucket, for example in **Cloudflare R2** (R2 > Create bucket, e.g. `clinic-backups`).
2. Create an API token for it with **Object Read & Write** on that bucket only (R2 > Manage API
   tokens). Note the access key ID, secret, and the S3 endpoint
   (`https://<account-id>.r2.cloudflarestorage.com`).
3. Add and verify the bucket expiry rule. Set `BACKUP_S3_RETENTION_DAYS` to the verified period.
4. Make an encryption key: `openssl rand -hex 32`. **Save it in a password manager.** Uploaded
   backups are encrypted with it and cannot be read without it.
5. On Render, set `BACKUP_S3_URL=https://<account-id>.r2.cloudflarestorage.com/clinic-backups`,
   `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` and `BACKUP_ENCRYPTION_KEY`.
   (Amazon S3 works too: `BACKUP_S3_URL=https://<bucket>.s3.ap-south-1.amazonaws.com`,
   `BACKUP_S3_REGION=ap-south-1`.)
6. From Render's **Shell**, run `npm run backup`. It should print "Uploaded (encrypted) as ...",
   and the file should appear in the bucket.
7. Practise a restore with a fresh backup and a quiet source. Follow the
   [verification and rollback steps](HOST-CUTOVER.md) before activating a restored database.

`npm run preflight` checks the configured backup settings and reports the latest backup
status since restart. Verify the actual uploaded file and bucket expiry separately.

## 7. What to measure in the two weeks

### Supervised pilot

Use **Pilot** in the signed-in dashboard. Deploying this code does not enroll a clinic or change messaging at clinics that have never enrolled. Keep real traffic disconnected until the host, account, phone rehearsal and clinic approval are ready.

1. **Approve the start.** Complete the current rehearsal, settle pending deposit holds and agree on staff coverage. The clinic owner records lead approval and can enter the previous 14 days of manual bookings and no-shows. Leave unknown figures blank. One clinic per database can have an unsigned pilot. The first local date counts as day one, starting at approval.
2. **Limit scope.** The pilot permits FAQs, bookings, changes, reminders and staff handovers. Voice transcription, new deposits, review requests, follow-ups and scheduled summaries stay off. Existing payment callbacks still reconcile. Run separate checks before expanding scope.
3. **Review each day.** Choose the local date, compare the scorecard with the manual register, verify the chats and calendar, check unresolved alerts and mark the day reviewed. The dashboard records reviewer and time. Owners can see the activity log. A late review remains visibly dated.
4. **Stop on critical incidents.** Any signed-in staff member can use **Pause automation** or **Report and pause**. Report wrong-patient actions, duplicate slots, missed urgent escalations and unexplained data loss immediately. Use the clinic's private incident process for case details. The dashboard records a category and staff ID. Staff must monitor incoming chats and contact patients directly. Emergency notices and staff alerts remain available. Already submitted sends cannot be recalled.
5. **Resume deliberately.** Review every affected chat, check appointments and payments, correct the problem and retest. An owner must confirm each issue resolved and resume separately. A new rehearsal run or changed clinic settings can suspend automation. Complete the current checks before resuming. The original end date stays fixed.
6. **Close the pilot.** At midnight after day 14 the clinic switches to staff handling. The owner records lead sign-off only after all daily reviews, a current completed rehearsal and closure of critical incidents and urgent handovers. Signing off leaves the clinic in staff handling. Any broader rollout needs a separate decision.

### How to read the scorecard

| Measure | Calculation |
| --- | --- |
| Bookings and no-shows | Bookings created during the selected period, excluding cancellations. No-shows use the scheduled visit time and staff-marked status. Compare against a manual period of equal length. |
| Failed changes and duplicate reports | Rejected move or cancel tools and outdated reminder actions. Duplicate slots are counted from incident reports, including resolved ones. Reconcile against the register to find omissions. |
| Reminders due, accepted and delivered | Each eligible appointment version and reminder type first seen due by the scheduler counts once across retries. Acceptance means the send returned successfully. Delivery requires a matching delivered or read receipt. A missing receipt leaves delivery unconfirmed. Check the register for reminders missed during downtime. |
| Handovers and staff response | Handovers opened in the period and how many are still open. The mean measures time to the first logged staff message after each alert. Calls and unanswered alerts contribute no reply time. |
| Estimated cost per booking | Operators alone see usage plus a prorated hosting share using a 30-day month, divided by non-cancelled bookings. No bookings means no estimate. |

Figures update as receipts arrive, visits change and records are erased. The review time records the staff action. It does not freeze these counts.

### Additional discussion with the clinic

These numbers are what will convince the doctor to keep paying:

- Patients who messaged, and how many after clinic hours.
- Bookings made by the bot, and how many of those patients came.
- No-shows compared with before (ask the clinic for a rough figure).
- How often staff had to step in, and why.
- Any wrong answer. Each one is a fix to the clinic file or the prompt.
- What the clinic costs you: the **Costs** page shows this month so far, per booking, and the
  whole month at this pace. Compare it with Anthropic's, Meta's and Render's own bills once, then
  use it to set the clinic's price.
