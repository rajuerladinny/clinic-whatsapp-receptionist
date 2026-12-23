# Working on Clinic WhatsApp Receptionist

A WhatsApp receptionist for small clinics in India: answers questions, books visits, sends reminders and alerts staff. Node 22, TypeScript, Express, SQLite, Claude via the Anthropic SDK. `PROJECT_OVERVIEW.md` has a file-by-file map; `docs/GO-LIVE.md` is the live-test checklist.

## Layout

- `src/handler.ts` conversation flow, `src/ai.ts` model calls, `src/booking.ts` slots
- `src/server.ts` webhook and dashboard routes, `src/whatsapp.ts` Cloud API
- `clinics/` clinic details; the example clinic is fictional
- `scripts/` add clinic or staff, preflight, backup and restore

## Run it

```bash
npm install
cp .env.example .env      # keep WHATSAPP_TOKEN empty for local work
npm run add-clinic -- clinics/example-clinic.json
npm run dev
```

## Checks before a pull request

```bash
npm run typecheck
npm test
```

## Project rules

- No medical advice, ever. Emergencies go to 108 and alert staff.
- Free slots come from the booking rules, never from the model.
- Patients can only change bookings that belong to their own number.
- Keep webhook signature checks for WhatsApp and Razorpay.
- Tests use stand-ins for Claude and WhatsApp. Use fictional patients and numbers only.

## Git

- Work on a branch and open a pull request. Do not push to `main`.
- Commit in the repo owner's name only, with no co-author or tool attribution lines.
- Never commit `.env` files, keys, local databases or build output.

## Handoff between AI tools

This project is worked on from more than one coding agent (Claude Code, Codex). `HANDOFF.md` in the repo root is how one picks up where the other stopped. It is git-ignored: never commit it.

**When you start:** if `HANDOFF.md` exists, read it, then run `git status`, `git diff` and `git log --oneline -5`. If the notes and the code disagree, trust the code and say so. Continue from "Next steps" unless the user asks for something else.

**While you work:** rewrite `HANDOFF.md` after each finished step, and before any long-running task. Do not wait for the end: a usage limit can stop the session without warning. Keep it under 60 lines, replace old notes instead of appending, and never put secrets or personal data in it.

Use this layout:

```markdown
# Handoff
Updated: <date, time, tool> | Branch: <branch>

## Goal
## Done
## In progress (files touched, what is half-finished)
## Decisions (and why)
## Checks run (command and result; say what was not run)
## Next steps (first one specific enough to start at once)
## Blockers or questions for the owner
```
