import { z } from "zod";
import { LANG_CODES } from "./i18n.js";

const time = z.string().regex(/^\d{2}:\d{2}$/, "use HH:MM, 24-hour");
const day = z.array(z.tuple([time, time])).default([]);

// Everything the receptionist knows about one clinic. Filled in from the
// one-page form the clinic completes during setup (see clinics/example-clinic.json).
export const ClinicProfile = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, numbers and dashes"),
  name: z.string(),
  doctorName: z.string(),
  speciality: z.string().default(""),
  // WhatsApp phone number ID from Meta (not the phone number itself).
  phoneNumberId: z.string(),
  // WhatsApp Business Account ID from Meta. Only used by `npm run preflight` to check
  // that the message templates are approved and that the app is subscribed to webhooks.
  businessAccountId: z.string().regex(/^\d+$/).optional(),
  // Optional per-clinic access token, if the clinic's WhatsApp account has its own.
  accessToken: z.string().optional(),
  // Staff phone numbers (with country code, digits only) that get alerts and summaries.
  staffPhones: z.array(z.string().regex(/^\d{10,15}$/)).default([]),
  address: z.string(),
  mapLink: z.string().default(""),
  phone: z.string().default(""),
  timezone: z.string().default("Asia/Kolkata"),
  fees: z.string().default(""),
  services: z.array(z.string()).default([]),
  faq: z.array(z.object({ q: z.string(), a: z.string() })).default([]),
  extraNotes: z.string().default(""),
  // Opening hours per weekday: list of [start, end] ranges in clinic local time.
  hours: z.object({
    mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day,
  }),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
  // Clinics with more than one doctor: each doctor gets their own calendar. Leave empty for a
  // one-doctor clinic (then doctorName, hours and the slot settings above are the calendar).
  // A doctor's hours, slot length and patients per slot default to the clinic's; the clinic's
  // holidays apply to everyone, and daysOff adds a doctor's own leave days. List the clinic's
  // original doctor first: appointments booked before doctors were added count as theirs.
  doctors: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, numbers and dashes"),
    name: z.string().min(1).max(60),
    speciality: z.string().max(60).default(""),
    hours: z.object({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }).optional(),
    daysOff: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
    slotMinutes: z.number().int().min(5).max(120).optional(),
    patientsPerSlot: z.number().int().min(1).max(10).optional(),
  })).default([])
    .refine((d) => new Set(d.map((x) => x.id)).size === d.length, "doctor ids must be different")
    .refine((d) => d.length !== 1, "list two or more doctors, or none for a one-doctor clinic"),
  slotMinutes: z.number().int().min(5).max(120).default(15),
  patientsPerSlot: z.number().int().min(1).max(10).default(1),
  bookingDaysAhead: z.number().int().min(1).max(90).default(14),
  // Reminder and summary times (clinic local hour, 0-23).
  eveningReminderHour: z.number().int().min(0).max(23).default(19),
  dailySummaryHour: z.number().int().min(0).max(23).default(21),
  // Languages the receptionist writes in: it answers each patient in their own language when it
  // is listed here, otherwise in the first one. Automatic messages (reminders, review requests...)
  // also go out in the patient's language, with English below. Codes: en, hi, te, ta, kn, ml, mr, bn, gu.
  languages: z.array(z.enum(LANG_CODES)).min(1).default(["hi", "en"])
    .refine((l) => new Set(l).size === l.length, "list each language once"),
  // Turn patients' voice notes into text (needs SARVAM_API_KEY on the server). Set false if the
  // clinic does not want recordings sent to the speech-to-text service.
  voiceNotes: z.boolean().default(true),
  // How long the bot stays quiet in a chat after staff take over or reply.
  botPauseHours: z.number().min(1).max(72).default(12),
  // Secret key for the clinic dashboard link. Long and random.
  dashboardKey: z.string().min(16),
  // Google review request, sent after staff mark a visit "Came". Off until `link` is set.
  // Every patient who came is asked (never only the happy ones: Google forbids that).
  reviews: z.object({
    // The clinic's "ask for reviews" link from Google Business Profile, e.g. https://g.page/r/XXXX/review
    link: z.string().regex(/^https:\/\/\S+$/, "use the full https:// link").optional(),
    // Hours after the appointment time before asking.
    delayHours: z.number().min(0.5).max(48).default(2),
    // Only send between these clinic local hours (not late at night).
    sendFromHour: z.number().int().min(0).max(23).default(9),
    sendUntilHour: z.number().int().min(1).max(24).default(20),
    // Ask the same patient again only after this many days.
    repeatAfterDays: z.number().int().min(30).max(730).default(180),
  }).default({ delayHours: 2, sendFromHour: 9, sendUntilHour: 20, repeatAfterDays: 180 }),
  // Follow-up reminders ("your 6-month check-up is due"). When staff mark a visit "Came", the
  // first rule whose words appear in the booking reason is planned (or `defaultRule` if none
  // match). Staff can change or remove it on the dashboard. Off while `rules` is empty.
  followUps: z.object({
    rules: z.array(z.object({
      // Shown to the patient: "your <name> at <clinic> is due".
      name: z.string().min(1).max(40),
      afterDays: z.number().int().min(1).max(730),
      // Words to look for in the booking reason, e.g. ["cleaning", "check-up"].
      match: z.array(z.string().min(1)).default([]),
    })).default([]),
    defaultRule: z.string().optional(),
    // Clinic local hour to send on the due day (sent until 8 PM).
    sendHour: z.number().int().min(7).max(19).default(11),
  }).default({ rules: [], sendHour: 11 })
    .refine((f) => !f.defaultRule || f.rules.some((r) => r.name === f.defaultRule), "defaultRule must be the name of one of the rules")
    .refine((f) => new Set(f.rules.map((r) => r.name)).size === f.rules.length, "rule names must be different"),
  // Advance deposit through the clinic's own Razorpay account. When on, a slot the bot books is
  // held for `holdMinutes` until the patient pays; unpaid holds are released. Off until
  // `depositRupees` and all three Razorpay values are set (Razorpay Dashboard > Account &
  // Settings > API keys, and > Webhooks for the webhook secret).
  payments: z.object({
    depositRupees: z.number().int().min(1).max(10000).optional(),
    holdMinutes: z.number().int().min(20).max(1440).default(30),
    // Told to the patient with the link and used by the receptionist to answer questions.
    note: z.string().max(300).default("It is adjusted in your fee at the clinic."),
    razorpayKeyId: z.string().optional(),
    razorpayKeySecret: z.string().optional(),
    razorpayWebhookSecret: z.string().optional(),
  }).default({ holdMinutes: 30, note: "It is adjusted in your fee at the clinic." }),
  // Names of the approved WhatsApp message templates (see docs/whatsapp-templates.md).
  templates: z.object({
    language: z.string().default("en"),
    // More languages the patient templates (reminder, review request, follow-up) are approved in,
    // with the same names. A patient whose language is listed gets the template in it.
    languages: z.array(z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/)).default([]),
    reminder: z.string().default("appointment_reminder"),
    staffAlert: z.string().default("staff_alert"),
    dailySummary: z.string().default("daily_summary"),
    reviewRequest: z.string().default("review_request"),
    followUp: z.string().default("follow_up_reminder"),
    // Meta "Authentication" template with a copy-code button; sends staff their password-reset code.
    loginCode: z.string().default("staff_login_code"),
  }).default({
    language: "en", languages: [], reminder: "appointment_reminder", staffAlert: "staff_alert",
    dailySummary: "daily_summary", reviewRequest: "review_request", followUp: "follow_up_reminder",
    loginCode: "staff_login_code",
  }),
});

export type ClinicProfile = z.infer<typeof ClinicProfile>;
export type Weekday = keyof ClinicProfile["hours"];
