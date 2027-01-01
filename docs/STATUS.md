# Project status: Swagatham (clinic WhatsApp receptionist)

Last updated: 1 January 2027

## Milestone tracker

The application is still in development. Live two-way WhatsApp delivery and the active production host remain unverified. Automated tests use fictional patients and simulated services.

| Milestone | Work delivered | Remaining evidence |
| --- | --- | --- |
| 1A · WhatsApp activation | Setup guidance and preflight checks | Verify the business account, billing and template approvals. Send and receive from a controlled phone. |
| 1B · Three booking fixes | [#21](https://github.com/rajuerladinny/clinic-whatsapp-receptionist/pull/21) merged. Strict dates, same-day moves and reminder retries have regression tests. | Engineering checks passed. |
| 2 · Prepare one host | [#22](https://github.com/rajuerladinny/clinic-whatsapp-receptionist/pull/22) merged. Standby mode, scheduler lock, demo isolation, privacy settings and restore checks. | Verify the [active host and cutover](HOST-CUTOVER.md), staff sign-ins, backup and recovery. |
| 3 · Prove recovery | [#23](https://github.com/rajuerladinny/clinic-whatsapp-receptionist/pull/23) merged. Durable inbox, queued alerts, duplicate protection and urgent fallback. | Run the [recovery drill](GO-LIVE.md#recovery-drill) with clinic staff. |
| 4 · Rehearse on phones | [#24](https://github.com/rajuerladinny/clinic-whatsapp-receptionist/pull/24) merged. Rehearsal dashboard, language checklists, test history and offline suite. | Record the [device checks](GO-LIVE.md#phone-rehearsal) in each launch language with consenting testers. |
| 5 · Supervised pilot | Owner start, staff pause, incident tracking, daily scorecard and sign-off controls implemented on the pilot branch. | Obtain clinic approval, run the [14-day supervised pilot](GO-LIVE.md#supervised-pilot), review each day and resolve all critical issues before sign-off. |

The last recorded hosting update reported Render suspended. Recheck the account and host before scheduling live tests.

---

## 1. Where it is blocked

The last recorded WhatsApp Manager status was **"Account Restricted: before you can begin messaging, you will need to
verify your business."**

- A "Hi" sent from a phone to the Meta test number does not reach the server. The first test send
  from Meta also failed with error **131031 (Business Account locked)**.
- Meta's verification needs **an official document in the business's legal name** (for example
  Udyam, GST, Shop and Establishment, or Certificate of Incorporation; Meta's verification screen
  lists what it accepts). The business ("Raju Tech Solutions") is **not registered yet**, so there
  is nothing to upload.
- Do not create new Meta accounts to get around the restriction; they are likely to be restricted too.

### Two ways forward (choose one)

| Route | What happens | Needs |
|---|---|---|
| **A. Register own business** | Register Raju Tech Solutions, then Security Center → Business Verification → "Setting up a WhatsApp Business account" → Start verification. Business type: Sole Proprietorship. | A registration document; name, address and phone in Meta exactly as on it; the website. Meta takes a few days to about 2 weeks. |
| **B. Pilot clinic's business** | A friendly doctor verifies their clinic's own Meta business with the clinic's documents, adds the clinic's WhatsApp number, and shares that WhatsApp account with the Raju Tech Solutions portfolio as a partner. The clinic's IDs are then updated on the server. | One willing clinic. No registration of our own. This is also the right long-term setup: each clinic owns its number. |

---

## 2. Done

### Product changes merged into `main`

| PR | What |
|---|---|
| MVP | AI receptionist: answers questions, books, changes and cancels visits, sends reminders, alerts staff |
| #1 | Ready for the first live WhatsApp test (preflight checks, go-live checklist) |
| #2 | Personal staff sign-ins and a dashboard |
| #3 | Google review requests after a visit |
| #4 | Follow-up reminders |
| #5 | Voice notes understood with Sarvam AI (needs `SARVAM_API_KEY`; off for now) |
| #6 | Advance deposits by Razorpay payment link |
| #7 | Nightly database backups, optional encrypted off-site copy |
| #8 | Staff password reset with a code on WhatsApp |
| #9 | A calendar for each doctor |
| #10 | Replies in the patient's language: English, Hindi, Telugu, Tamil, Kannada, Malayalam, Marathi, Bengali, Gujarati |
| #11 | Operator-only Costs page |
| #12 | Demo chat page that looks like WhatsApp on a phone |
| #13 | Modern dashboard: week strip, tiles, appointment cards |
| #14 | Chat, Costs, Staff and sign-in pages restyled to match |
| #15 | `/privacy` and `/data-deletion` pages, and `npm run delete-patient` for deletion requests |
| #16 | Public homepage at `/` |
| #17 | Product renamed to **Swagatham** |
| #18 | Shared instructions for AI coding tools (`AGENTS.md`) and handoff steps |
| #19 | Pilot status and open actions |
| #20 | Oracle setup and hosting guide |
| #21 | Strict dates, transactional appointment moves and reminder retries |
| #22 | Standby mode, scheduler lock, demo isolation and restore verification |
| #23 | Durable inbox and alerts, payment recovery and urgent routing |
| #24 | Per-language phone rehearsal dashboard, preflight evidence and owner history export |

PR #24 passed typechecking and 268 tests with simulated services. The [Milestone 4 rehearsal](GO-LIVE.md#phone-rehearsal) still requires controlled devices and clinic review.

### Earlier Render setup, before suspension

- Web service previously configured at https://clinic-receptionist-724j.onrender.com with auto-deploy from `main` and a
  database on a persistent disk at `/var/data`.
- Set on Render: Claude API key, WhatsApp permanent token, WhatsApp App secret, verify token,
  operator phone, `OPERATOR_NAME`, `PRIVACY_EMAIL`, `PRODUCT_NAME=Swagatham`.
- Demo clinic `smile-dental-demo` loaded, with the Meta test number's IDs and a random dashboard key.
- The owner has an owner sign-in; the Costs tab shows for operators.
- Note: saving environment variables in the Render dashboard did not restart the app; trigger a
  deploy (or use Manual Deploy) after changing them.

### Meta (WhatsApp Cloud API)

- Business portfolio "Raju Tech solutions"; app "Clinic Receptionist" with the WhatsApp use case.
- Free test number assigned; a system user with Admin rights holds the app and the WhatsApp account,
  and its **permanent token** is on Render.
- Webhook: callback URL `https://clinic-receptionist-724j.onrender.com/webhook`, verified and saved,
  `messages` field subscribed.
- App **published** (live mode), with the privacy policy and data deletion URLs, icon and category.
- Meta's webhook **Test** reached the server and **passed the signature check** (the server logged
  "No clinic for phone_number_id 123456123", which is correct for Meta's pretend number). So the
  URL, verify token, App secret and server are all right.

### Business side

- Pitch kit written (Claude Doc), with the cost per clinic: about ₹1,700 a month for one clinic,
  about ₹1,100 each across 10.
- Name chosen: legal business **Raju Tech Solutions**, product **Swagatham**. "ClinicDesk" was
  dropped because several similar clinic products already use that name.
- Competitor scan done (January 2027): SQube AI (from ₹999/month), CareBuddy AI (₹2,999 and
  ₹6,999/month), Doxmate, ReceptionAI, RingDesk, CareDesk AI, Dynamo AI (voice), plus Practo Ray and
  general WhatsApp tools (AiSensy, Interakt, WATI). Suggested positioning: Telugu and Kannada towns,
  voice notes, in-person local setup, price around ₹2,500–3,500 a month, free 30-day pilot.

---

## 3. Pending

### Blocking real WhatsApp messages

- [ ] **Business verification**: route A or route B above.

### Before the first real clinic

- [ ] **Message templates**: submit in WhatsApp Manager and get them approved (wording in
      `docs/whatsapp-templates.md`): `appointment_reminder`, `staff_alert`, `daily_summary`,
      `follow_up_reminder`, `staff_login_code`, and `review_request` if review requests are on.
      Preflight reports these as missing. They are needed for any message the receptionist starts
      itself (reminders, alerts, summaries); replies to a patient's message do not need them.
- [ ] **Payment method** in Meta (an Indian one, billed in rupees), for template messages.
- [ ] Run `npm run preflight -- <clinic-id> --rehearsal` on the active host. Resolve failures and review warnings.
- [ ] Record all phone checks in **Rehearsal** for every launch language. Review any failed or blocked checks and retest before the supervised pilot.
- [ ] **The clinic's own number and details**: add the clinic with `npm run add-clinic`, then
      create staff sign-ins with `npm run add-staff`.
- [ ] **First live test**: send "Hi" from a phone, check the reply and that the chat shows under
      Recent chats on `/dashboard/<clinic-id>`.

### Hosting

- [ ] Confirm the current status of Render and Oracle. Record which host will be active.
- [ ] Compare a separate restore with the source, verify sign-ins and policy pages, and
      check that only the chosen host schedules messages. Keep the old disk for rollback.

### Website

- [ ] Add on Render once there is a registered address: `BUSINESS_ADDRESS`, `BUSINESS_PHONE`
      (exactly as on the registration document), and check `OPERATOR_NAME` matches it exactly.
- [ ] Keep the pilot demo disabled. Use a separate test deployment for the fictional example.
- [ ] Optional: buy a domain (for example swagatham.in, if free) and point it at the Render service.
      swagatham.com is taken; swagathamhealth.com and getswagatham.com looked free.
- [ ] Check "Swagatham" in the Indian trademark search (ipindia.gov.in) before buying a domain.

### Optional features to switch on

- [ ] Voice notes: add `SARVAM_API_KEY` on Render.
- [ ] Off-site backups: add the `BACKUP_S3_*` settings (for example Cloudflare R2).
- [ ] Deposits: add the clinic's Razorpay keys.

### Later

- [ ] A lawyer's review of the privacy policy before signing paying clinics.
- [ ] Find 2–3 pilot clinics; show them the demo chat first.
- [ ] A one-page competitor comparison for the pitch kit.

---

## 4. Previous Render links and useful commands

- Website: https://clinic-receptionist-724j.onrender.com/
- Demo chat: https://clinic-receptionist-724j.onrender.com/demo/smile-dental-demo
- Dashboard: https://clinic-receptionist-724j.onrender.com/dashboard/smile-dental-demo
- Privacy pages: `/privacy` and `/data-deletion`
- Health check: `/health`
- Render Shell commands: `npm run preflight -- <clinic-id>`, `npm run add-clinic -- <file>`,
  `npm run add-staff -- <clinic-id> <mobile> "<name>" --owner`,
  `npm run delete-patient -- <clinic-id> <number> [--yes]`, `npm run backup`
- Go-live checklist: `docs/GO-LIVE.md`
- Template wording: `docs/whatsapp-templates.md`
