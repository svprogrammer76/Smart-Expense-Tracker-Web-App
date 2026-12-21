import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import cron from "node-cron";
import { createApp } from "./app.js";

// npm workspaces run scripts from apps/api, so resolve the shared root .env
// relative to this file instead of relying on process.cwd().
dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const prisma = new PrismaClient();
const app = createApp(prisma);
const port = Number(process.env.PORT || 3001);
const server = app.listen(port, () => console.log(`Expense API listening on ${port}`));

// Materialize due subscriptions once daily. Advance from the rule's scheduled date to avoid drift.
cron.schedule("0 6 * * *", async () => {
  const now = new Date();
  const rules = await prisma.recurringRule.findMany({ where: { active: true, nextRun: { lte: now } } });
  for (const rule of rules) await prisma.$transaction(async tx => {
    const user = await tx.user.findUnique({ where: { id: rule.userId }, select: { currency: true } });
    const amount = Number(rule.amount); const baseRate = { INR: 1, USD: 83, EUR: 90, GBP: 105 };
    const amountBase = Math.round(amount * (baseRate[rule.currency] || 1) / (baseRate[user?.currency || "INR"] || 1) * 100) / 100;
    await tx.transaction.create({ data: { userId: rule.userId, amount, amountBase: -amountBase, currency: rule.currency, categoryId: rule.categoryId, date: rule.nextRun, description: rule.description || "Recurring expense", source: "recurring", recurringId: rule.id } });
    const next = new Date(rule.nextRun); if (rule.pattern === "weekly") next.setDate(next.getDate() + 7); else if (rule.pattern === "yearly") next.setFullYear(next.getFullYear() + 1); else next.setMonth(next.getMonth() + 1);
    await tx.recurringRule.update({ where: { id: rule.id }, data: { nextRun: next } });
  });
});

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => { server.close(); await prisma.$disconnect(); process.exit(0); });
