# Moneta · Smart Expense Tracker

A full-stack personal finance tracker for recording income and expenses, setting budgets, managing recurring costs, importing bank CSVs, and understanding monthly cashflow.

## Stack

- React, Vite, Tailwind CSS, Recharts, and a responsive installable PWA shell
- Express API with JWT authentication, bcrypt password hashing, Zod validation, Helmet, and rate limits
- Prisma ORM with PostgreSQL
- Vitest, Testing Library, and Supertest

## Run locally

1. Install Node.js 20+ and Docker Desktop.
2. Copy `.env.example` to `.env` and set a private `JWT_SECRET`.
3. Start PostgreSQL: `docker compose up -d db`
4. Install packages: `npm install`
5. Generate Prisma Client: `npm run db:generate --workspace apps/api`
6. Create/update the development schema: `npm run db:migrate --workspace apps/api` (or `npx prisma db push --schema apps/api/prisma/schema.prisma` for a quick local demo).
7. Start the API and web app: `npm run dev`

The dashboard is at http://localhost:5173 and the API health check is at http://localhost:3001/health. Docker Compose can start the complete stack with `docker compose up --build`.

## Tests and build

- `npm test` runs the API and frontend test suites.
- `npm run build` builds the production frontend.

## Product notes

- Expense and income amounts are entered as positive values. The API stores expense `amountBase` as negative and income as positive so report totals stay consistent.
- Currency conversion uses demo rates in the API and recurring worker. Replace these with a trusted FX source for real financial use.
- Receipt OCR is intentionally a stub. It returns sample lines and a draft transaction; it does not process image contents.
- The service worker caches the app shell for offline launch. Data changes still require an API connection.
- Recurring rules are materialized at 06:00 UTC by the API worker. Budgets expose 80% usage alerts in reports and the dashboard.

## Security basics

Passwords are bcrypt-hashed, input is validated, auth endpoints are rate-limited, API responses use Helmet headers, CORS is origin-restricted, and user-owned records are queried by authenticated user ID. Set a strong secret, serve over HTTPS, and configure production origins before deployment.
