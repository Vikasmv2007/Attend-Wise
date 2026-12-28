# AttendWise

**Attendance Ledger & Term Planner for College Students**

AttendWise is a modern, full-stack attendance tracking and semester planning platform designed to help students stay above minimum attendance thresholds, simulate absences before skipping classes, protect 1-credit courses and labs, and sync schedules with Google Calendar and Gmail.

---

## Features

- **Dashboard & Live Overview** — Track overall attendance percentage, safe skips remaining, recovery classes needed, and today's class timeline with one-click marking (`Attended`, `Missed`, `Cancelled`).
- **Attendance Ledger** — Manage courses, credit weights, custom minimum attendance rules (e.g., 75% / 80%), quick session logging, and inline filtering (Below 75%, 1-Credit, Labs).
- **AI Timetable Importer** — Upload a timetable image (`PNG`, `JPG`, `WebP`), `PDF`, `Excel`, or `CSV` (or paste raw text) to automatically extract subjects, faculty, codes, rooms, and weekly slots using Groq / Gemini AI.
- **Academic Calendar & Special Working Days** — Support for holidays, exam blocks, cancelled classes, and substitute-day timetables (e.g., Saturday following Monday's schedule).
- **Absence Planner & Multi-Week Simulator** — Simulate the exact cumulative impact of skipping a day or multi-week stretch before committing.
- **Productivity & Free-Day Planner** — Automatically identify safe free days while protecting 1-credit courses, labs, and minimum attendance thresholds.
- **Gmail & Google Calendar Sync** — Connect Google Calendar and Gmail to detect event invites, deadlines, and cancellations without risking attendance.
- **Modern 3D Glassmorphic UI** — Dark-first obsidian theme with subtle blue, violet, and emerald ambient glows, frosted-glass cards, tactile 3D buttons, light mode toggle, and `prefers-reduced-motion` support.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide Icons, Motion |
| **Backend** | Express 4, TypeScript (`tsx`), Firebase Admin SDK |
| **Auth & Storage** | Firebase Authentication (Google Sign-In), Cloud Firestore (with in-memory fallback) |
| **AI Extraction** | Groq API / Google Gemini API (`@google/genai`), Tesseract.js OCR, `pdf-parse`, `exceljs` |
| **Testing** | Node.js Test Runner via `tsx --test` |

---

## Getting Started

### Prerequisites

- **Node.js** 20+ (or Bun)
- A **Firebase** project (free **Spark** plan works) with:
  - **Authentication** → Google Sign-In enabled
  - **Cloud Firestore** database created
- A **Groq API Key** or **Gemini API Key** (for AI timetable extraction)

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/Vikasmv2007/Attend-Wise.git
cd Attend-Wise

# 2. Install dependencies
npm install

# 3. Configure environment variables
cp .env.example .env
```

Edit `.env` and add at least one AI API key:

```env
GROQ_API_KEY=your_groq_api_key_here
# or
GEMINI_API_KEY=your_gemini_api_key_here
```

### Firebase Configuration

Update `firebase-applet-config.json` with your Firebase web app config:

```json
{
  "projectId": "your-project-id",
  "appId": "your-app-id",
  "apiKey": "your-api-key",
  "authDomain": "your-project-id.firebaseapp.com",
  "firestoreDatabaseId": "(default)",
  "storageBucket": "your-project-id.firebasestorage.app",
  "messagingSenderId": "your-sender-id",
  "measurementId": "",
  "oAuthClientId": "",
  "recaptchaSiteKey": ""
}
```

> **Note:** To enable Gmail & Google Calendar sync, turn on **Gmail API** and **Google Calendar API** in Google Cloud Console for your Firebase project.

### Running Locally

```bash
npm run dev
```

Open **http://localhost:3000** in your browser.

---

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Express + Vite development server on port `3000` |
| `npm run build` | Build the production frontend bundle into `dist/` |
| `npm run start` | Run the server via `tsx server.ts` |
| `npm run lint` | Run TypeScript type-checking (`tsc --noEmit`) |
| `npm run test` | Run attendance engine unit tests |

---

## Contributing

Contributions are welcome!

1. Fork the repository
2. Create a feature branch (`git checkout -b feat/your-feature`)
3. Make your changes and verify:
   ```bash
   npm run lint
   npm run test
   npm run build
   ```
4. Commit your changes (`git commit -m "feat: describe your change"`)
5. Push to your branch and open a Pull Request

---

## Security Note

- Never commit `.env` files, API keys, or service-account credentials.
- Use `.env.example` as a template with empty values only.

---

## License

This project is open source. See the repository for license details.
