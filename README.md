# AttendWise 🎓✨

> **Intelligent College Attendance Tracker & Timetable Manager** powered by React, TypeScript, Tailwind CSS, and Gemini AI.

![AttendWise Banner](https://img.shields.io/badge/status-active-success.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat&logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?style=flat&logo=react&logoColor=61DAFB)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=flat&logo=tailwind-css&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue.svg)

---

## 🚀 Overview

**AttendWise** is a modern, feature-rich web application designed for college and university students to effortlessly manage class schedules, track daily attendance against institutional thresholds (e.g., 75% or 80%), plan safe absences ("bunks"), and automatically extract timetables and academic calendars from PDF, Excel, CSV, or image uploads using **Gemini AI**.

---

## ✨ Key Features

- **🤖 AI Document & OCR Import**: Upload your college timetable (PDF, image, Excel, CSV) or academic calendar and let Gemini AI instantly extract courses, lectures, labs, instructors, room numbers, holidays, and exam dates.
- **🛡️ Smart Attendance Projection**: Real-time calculation of your current attendance percentage against subject-specific minimum thresholds.
- **🏖️ Safe Skips & Bunk Planner**: Simulate future absences to see exactly how many classes you can safely skip without falling below your target percentage, or calculate the exact number of recovery classes needed if you're falling behind.
- **📅 Academic Calendar & Holiday Sync**: Automatically excludes college holidays, semester breaks, and public holidays from future attendance projections.
- **🔄 Special Working Days**: Handles substitute timetables (e.g., "Saturday following Monday timetable") seamlessly.
- **🔒 Secure & Persistent**: Supports both local session caching and persistent backend synchronization.

---

## 🛠️ Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS, Lucide React icons, Motion animations.
- **Backend**: Node.js, Express, Vite middleware.
- **AI Integration**: Google Gen AI SDK (`@google/genai`) with fallback deterministic heuristics.
- **Document Parsers**: `exceljs`, `pdf-parse`.
- **Testing**: Node.js native test runner (`tsx --test`).

---

## 📦 Getting Started

### Prerequisites

- Node.js (v18 or higher recommended)
- npm or pnpm

### Installation

1. **Clone the repository**:
   ```bash
   git clone https://github.com/your-username/attendwise.git
   cd attendwise
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Configure Environment Variables**:
   Create a `.env` file in the root directory:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   ```

4. **Run Development Server**:
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 🧪 Testing & Quality Assurance

Run the comprehensive unit test suite:
```bash
npm test
```

Type checking and linting:
```bash
npm run lint
```

Build for production:
```bash
npm run build
```

---

## 📂 Project Structure

```text
├── server.ts              # Express server entry point
├── src/
│   ├── App.tsx            # Main application container
│   ├── main.tsx           # React entry point
│   ├── components/        # UI components (AttendanceView, TimetableImporter, Settings, etc.)
│   ├── lib/
│   │   ├── gemini.ts      # Gemini AI document OCR & fallback extraction engine
│   │   ├── attendanceEngine.ts # Core attendance calculation & projection logic
│   │   └── __tests__/     # Unit test suite
│   └── routes/            # Backend API routes
├── package.json
└── README.md
```

---

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the Project
2. Create your Feature Branch (`git checkout -b feature/AmazingFeature`)
3. Commit your Changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the Branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

---

## 📄 License

Distributed under the MIT License. See `LICENSE` for more information.
