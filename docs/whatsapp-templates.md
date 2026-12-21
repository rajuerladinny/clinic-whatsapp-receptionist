# WhatsApp message templates to submit to Meta

WhatsApp only allows free-form messages within 24 hours of the patient's last message.
Reminders, staff alerts and the nightly summary can go outside that window, so they use
approved templates. Create the first three in WhatsApp Manager > Message templates, category
**Utility**, language **English** (add a Hindi version later with the same name and
language `hi`, then set `templates.language` in the clinic file). The fourth is only for clinics that use Google review requests, and the fifth for follow-up reminders. The sixth, an **Authentication** template, lets staff reset a forgotten password themselves.

Names must match the clinic file's `templates` section (defaults shown).

**Templates in more languages.** For a clinic whose patients write Telugu, Tamil, etc. (see
`languages` in docs/GO-LIVE.md), add a version of the patient templates (`appointment_reminder`,
`review_request`, `follow_up_reminder`) in that language: same name, same values in the same
order, same buttons in the same order, with the language set in WhatsApp Manager (Telugu `te`,
Tamil `ta`, Kannada `kn`, Malayalam `ml`, Marathi `mr`, Bengali `bn`, Gujarati `gu`, Hindi `hi`).
Once approved, list the codes in the clinic file, e.g. `"templates": { "languages": ["te"] }`.
Patients whose language is listed then get the template in it; everyone else gets the
`templates.language` version. Staff templates (`staff_alert`, `daily_summary`,
`staff_login_code`) stay in one language. Have a native speaker write or check the wording.

## 1. `appointment_reminder` (sent to patients)

Body:

```
Namaste {{1}}, this is a reminder of your appointment at {{2}} on {{3}}. Please tap Confirm, or Reschedule if you need another time.
```

Buttons: two **Quick reply** buttons, in this order: `Confirm`, `Reschedule`.

Sample values for review: `Amit`, `Smile Dental Clinic`, `Thu, 17 Dec, 10:00 AM`.

## 2. `staff_alert` (sent to clinic staff)

Body:

```
Patient {{1}} needs the clinic team: {{2}}. Open the chat: {{3}}
```

Sample values: `Amit (+919811111111)`, `Asked about insurance`, `https://your-app.onrender.com/dashboard/clinic/chat/919811111111`

## 3. `daily_summary` (sent to the doctor every night)

Body:

```
Daily summary for {{1}}: {{2}} patients messaged, {{3}} new bookings, {{4}} appointments today, {{5}} no-shows, {{6}} chats need your team. Tomorrow: {{7}} appointments. Dashboard: {{8}}
```

Sample values: `Wed 16 Dec`, `14`, `6`, `11`, `1`, `2`, `9`, `https://your-app.onrender.com/dashboard/clinic`

## 4. `review_request` (sent to patients after a visit, optional)

Only needed if the clinic file has `reviews.link`. Submit it as **Utility**; Meta may move it
to **Marketing**, which costs more per message. It is only used when the patient has not
written in the last 24 hours; otherwise the app sends the same words as a free message.

Body:

```
Namaste {{1}}, thank you for visiting {{2}}. Could you share your experience on Google? It takes a minute: {{3}}
```

No buttons. Sample values: `Amit`, `Smile Dental Clinic`, `https://g.page/r/CaBcDeFgHiJkEBM/review`

## 5. `follow_up_reminder` (sent to patients when a follow-up is due, optional)

Only needed if the clinic file has `followUps.rules`. Submit it as **Utility**; Meta may move it
to **Marketing**. It is only used when the patient has not written in the last 24 hours;
otherwise the app sends the same words with free buttons.

Body:

```
Namaste {{1}}, your {{2}} at {{3}} is due. Would you like to book a time?
```

Buttons: two **Quick reply** buttons, in this order: `Book a time`, `Not now`.

Sample values: `Amit`, `6-month check-up`, `Smile Dental Clinic`

## 6. `staff_login_code` (password-reset code for staff, recommended)

Sent to a staff member's own WhatsApp when they tap **Forgot password?** on the dashboard
sign-in page. Without it, the owner has to send a new sign-in link instead.

Create it as category **Authentication** (not Utility), language **English**. Meta writes the
words itself; choose:

- Code delivery: **Copy code** (button text `Copy code`)
- Add security recommendation: on ("For your security, do not share this code.")
- Add expiry time: on, **10 minutes** (the app's codes stop working after 10 minutes)

Meta's body then reads like `*{{1}}* is your verification code. For your security, do not share this code.`
The app fills `{{1}}` and the Copy code button with the same 6-digit code. If Meta asks for a
sample, use any 6 digits, e.g. `482913`.

Authentication messages are charged at Meta's authentication rate for India, which is lower
than Utility; a clinic sends only a handful a month.

After approval, `npm run preflight -- <clinic-id>` confirms each template is approved and has the number of values and buttons the app sends (it needs `businessAccountId` in the clinic file).
