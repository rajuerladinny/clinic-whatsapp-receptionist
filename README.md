# Clinic WhatsApp AI receptionist

A WhatsApp receptionist for small clinics in India. It replies to patients 24x7 in Hindi,
Hinglish or English, books appointments, sends reminders, hands chats to clinic staff, and
sends the doctor a summary every night.

> Status: MVP. Tested with automated tests and a demo mode. Not yet tried against a live
> WhatsApp number or the live Claude API; do that first (see "Going live").

## What it does

| Feature | How |
| --- | --- |
| Instant replies 24x7 | Claude (`claude-haiku-5-5`) answers using the clinic's profile file only. Never gives medical advice; emergencies are told to call 108. |
| Booking | Claude checks real free slots (clinic hours, holidays, slot length) and books, reschedules or cancels through tools. |
| Reminders | Evening before (default 7 PM) and 2 hours before, with Confirm / Reschedule buttons. Uses free interactive buttons if the patient wrote in the last 24 hours, otherwise the `appointment_reminder` template. |
| Hand-over to staff | Claude alerts staff when it cannot answer, the patient wants a person, or it is urgent. Staff can take over from the dashboard, or just reply from the WhatsApp Business app (coexistence): the bot then stays quiet in that chat for 12 hours. |
| Nightly summary | One WhatsApp message to the doctor: enquiries, bookings, no-shows, chats needing attention, tomorrow's count. |
| Clinic dashboard | Mobile web page: appointments by day (mark Came / No-show / Cancel), chats needing attention, chat view with Take over and Reply. |
| Demo chat | `/demo/<clinic-id>` looks like WhatsApp and runs the real bot, but sends nothing to real phones. For sales visits. |

Voice notes and photos are not understood yet: the bot asks the patient to type and alerts staff.

## Run it on your computer

Needs Node.js 22 or newer.

```bash
npm install
cp .env.example .env          # add ANTHROPIC_API_KEY; leave WHATSAPP_TOKEN empty for demo mode
npm run add-clinic -- clinics/example-clinic.json
node --env-file=.env node_modules/.bin/tsx src/index.ts
# open http://localhost:3000/demo/smile-dental-demo
```

`npm test` runs the automated tests (they use a fake Claude and a fake WhatsApp, so no keys are needed).
`npm run typecheck` checks types.

## Add a clinic

1. Copy `clinics/example-clinic.json` to `clinics/<clinic-id>.json` and fill it in from the clinic's one-page form.
   Put the clinic's WhatsApp **phone number ID** (from Meta, not the phone number) in `phoneNumberId`,
   and a long random `dashboardKey` (for example from `openssl rand -hex 16`).
2. Run `npm run add-clinic -- clinics/<clinic-id>.json`. It prints the dashboard link to give the clinic.
   Running it again with the same id updates the clinic.

Clinic files hold the dashboard key, so do not commit real clinics' files to a public place.

## Going live

1. Deploy: on Render, New > Blueprint > this repo (`render.yaml`). Set `ANTHROPIC_API_KEY`, `PUBLIC_BASE_URL`,
   and later `WHATSAPP_TOKEN` and `WHATSAPP_APP_SECRET`. Add the clinic with Render's Shell tab.
2. Meta: create an app with the WhatsApp product, add the clinic's number, create a permanent
   System User token with `whatsapp_business_messaging` and `whatsapp_business_management`.
3. Webhook: callback URL `https://<your-app>/webhook`, verify token = `WHATSAPP_VERIFY_TOKEN`.
   Subscribe to `messages` (and `smb_message_echoes` if the clinic uses coexistence with the Business app).
4. Submit the three templates in [docs/whatsapp-templates.md](docs/whatsapp-templates.md).
5. Test with your own phone before switching the clinic on. Set `DEMO_MODE=false` once you do not need the demo page.

Using a provider (BSP) instead of Meta directly: if it exposes the Cloud API format, set `WHATSAPP_API_BASE`
to its URL. Otherwise only `src/whatsapp.ts` (sending and webhook parsing) needs a new adapter.

## Code map

| File | Purpose |
| --- | --- |
| `src/server.ts` | HTTP routes: webhook, dashboard, demo page, health |
| `src/handler.ts` | What happens when a patient message arrives |
| `src/ai.ts` | Claude prompt, tools and tool loop |
| `src/booking.ts` | Free slots, booking, cancelling |
| `src/scheduler.ts` | Reminders and nightly summary (runs every minute) |
| `src/dashboard.ts` | Clinic staff web pages |
| `src/whatsapp.ts` | Sending messages and reading Meta webhooks |
| `src/db.ts` | SQLite storage |
| `src/clinic.ts` | Clinic profile format |

## Costs to watch

- Claude Haiku 5.5: about Rs 0.03 to 0.05 per reply. `AI_MAX_REPLIES_PER_PATIENT_PER_HOUR` caps abuse.
- WhatsApp: replies to patients are service messages (first 1,000 a month per number free in India);
  reminder templates are utility messages. Reminders use free buttons when the chat window is open.
- Render Starter plan plus a 1 GB disk.
