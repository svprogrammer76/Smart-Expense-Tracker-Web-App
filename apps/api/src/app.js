import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import multer from "multer";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import { suggestCategory } from "./categorize.js";

const defaults = ["Food & dining", "Transport", "Housing", "Shopping", "Bills & utilities", "Health", "Entertainment", "Other"];
const currencyCode = z.string().regex(/^[A-Za-z]{3}$/).transform(v => v.toUpperCase());
const transactionInput = z.object({ amount: z.coerce.number().positive(), currency: currencyCode.default("INR"), date: z.coerce.date(), description: z.string().trim().max(240).optional().default(""), categoryId: z.string().optional().nullable(), type: z.enum(["expense", "income"]).default("expense"), source: z.enum(["manual", "csv", "ocr", "recurring"]).default("manual") });

export function createApp(prisma, { jwtSecret = process.env.JWT_SECRET || "local-development-secret-change-me", corsOrigin = process.env.CORS_ORIGIN || "http://localhost:5173" } = {}) {
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: corsOrigin.split(","), credentials: false }));
  app.use(express.json({ limit: "1mb" }));
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
  const authenticate = (req, res, next) => {
    const token = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : "";
    try { req.user = jwt.verify(token, jwtSecret); return next(); }
    catch { return res.status(401).json({ error: "Please sign in to continue." }); }
  };
  const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const getCategory = async (userId, id) => id ? prisma.category.findFirst({ where: { id, userId } }) : null;
  const convert = async (userId, amount, currency) => {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { currency: true } });
    const base = user?.currency || "INR";
    const ratesToInr = { INR: 1, USD: 83, EUR: 90, GBP: 105, CAD: 61, AUD: 55, JPY: 0.56 };
    if (currency === base) return amount;
    if (ratesToInr[currency] && ratesToInr[base]) return Math.round(amount * ratesToInr[currency] / ratesToInr[base] * 100) / 100;
    return amount;
  };
  const inferCategory = async (userId, description, type) => {
    const name = suggestCategory(description);
    if (!name) return null;
    return prisma.category.findFirst({ where: { userId, name, type: type === "income" ? "INCOME" : "EXPENSE" } });
  };

  app.get("/health", (_req, res) => res.json({ status: "ok" }));
  app.post("/auth/register", authLimiter, asyncRoute(async (req, res) => {
    const body = z.object({ email: z.string().email().transform(v => v.toLowerCase()), password: z.string().min(8), name: z.string().trim().min(1).max(80).optional(), currency: currencyCode.default("INR") }).parse(req.body);
    if (await prisma.user.findUnique({ where: { email: body.email } })) return res.status(409).json({ error: "An account with this email already exists." });
    const user = await prisma.user.create({ data: { email: body.email, name: body.name, currency: body.currency, password: await bcrypt.hash(body.password, 12) } });
    await prisma.category.createMany({ data: defaults.map(name => ({ userId: user.id, name, type: "EXPENSE" })).concat([{ userId: user.id, name: "Salary", type: "INCOME" }, { userId: user.id, name: "Other income", type: "INCOME" }]), skipDuplicates: true });
    return res.status(201).json({ token: jwt.sign({ id: user.id, email: user.email }, jwtSecret, { expiresIn: "7d" }), user: { id: user.id, email: user.email, name: user.name, currency: user.currency } });
  }));
  app.post("/auth/login", authLimiter, asyncRoute(async (req, res) => {
    const { email, password } = z.object({ email: z.string().email().transform(v => v.toLowerCase()), password: z.string().min(1) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.password))) return res.status(401).json({ error: "Email or password is incorrect." });
    return res.json({ token: jwt.sign({ id: user.id, email: user.email }, jwtSecret, { expiresIn: "7d" }), user: { id: user.id, email: user.email, name: user.name, currency: user.currency } });
  }));
  app.get("/auth/me", authenticate, asyncRoute(async (req, res) => { const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, email: true, name: true, currency: true } }); res.json({ user }); }));
  app.patch("/auth/profile", authenticate, asyncRoute(async (req, res) => { const body = z.object({ name: z.string().trim().min(1).max(80).optional(), currency: currencyCode.optional() }).parse(req.body); const user = await prisma.user.update({ where: { id: req.user.id }, data: body, select: { id: true, email: true, name: true, currency: true } }); res.json({ user }); }));

  app.get("/categories", authenticate, asyncRoute(async (req, res) => res.json(await prisma.category.findMany({ where: { userId: req.user.id }, orderBy: [{ type: "asc" }, { name: "asc" }] }))));
  app.post("/categories", authenticate, asyncRoute(async (req, res) => { const body = z.object({ name: z.string().trim().min(1).max(40), type: z.enum(["EXPENSE", "INCOME"]), icon: z.string().max(8).optional() }).parse(req.body); const cat = await prisma.category.create({ data: { ...body, userId: req.user.id } }); res.status(201).json(cat); }));

  app.get("/transactions", authenticate, asyncRoute(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1), size = Math.min(100, Math.max(1, Number(req.query.size) || 20));
    const where = { userId: req.user.id };
    if (req.query.from || req.query.to) where.date = { ...(req.query.from ? { gte: new Date(String(req.query.from)) } : {}), ...(req.query.to ? { lte: new Date(String(req.query.to)) } : {}) };
    const [items, total] = await Promise.all([prisma.transaction.findMany({ where, include: { category: true }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (page - 1) * size, take: size }), prisma.transaction.count({ where })]);
    res.json({ items, total, page, size });
  }));
  app.post("/transactions", authenticate, asyncRoute(async (req, res) => {
    const body = transactionInput.parse(req.body); let categoryId = body.categoryId;
    if (categoryId && !(await getCategory(req.user.id, categoryId))) return res.status(400).json({ error: "Choose a valid category." });
    if (!categoryId) categoryId = (await inferCategory(req.user.id, body.description, body.type))?.id || null;
    const amountBase = await convert(req.user.id, body.amount, body.currency) * (body.type === "income" ? 1 : -1);
    const txn = await prisma.transaction.create({ data: { userId: req.user.id, amount: body.amount, amountBase, currency: body.currency, date: body.date, description: body.description, categoryId, source: body.source }, include: { category: true } });
    res.status(201).json(txn);
  }));
  app.delete("/transactions/:id", authenticate, asyncRoute(async (req, res) => { const found = await prisma.transaction.findFirst({ where: { id: req.params.id, userId: req.user.id } }); if (!found) return res.status(404).json({ error: "Transaction not found." }); await prisma.transaction.delete({ where: { id: found.id } }); res.status(204).end(); }));

  app.get("/budgets", authenticate, asyncRoute(async (req, res) => {
    const budgets = await prisma.budget.findMany({ where: { userId: req.user.id }, include: { category: true }, orderBy: { createdAt: "desc" } });
    const now = new Date(); const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const totals = await prisma.transaction.groupBy({ by: ["categoryId"], where: { userId: req.user.id, date: { gte: start }, amountBase: { lt: 0 } }, _sum: { amountBase: true } });
    res.json(budgets.map(b => ({ ...b, spent: Math.abs(Number(totals.find(t => t.categoryId === b.categoryId)?._sum.amountBase || 0)) })));
  }));
  app.post("/budgets", authenticate, asyncRoute(async (req, res) => { const body = z.object({ categoryId: z.string().nullable().optional(), period: z.enum(["monthly", "weekly"]).default("monthly"), amount: z.coerce.number().positive(), currency: currencyCode.default("INR"), startOn: z.coerce.date().optional() }).parse(req.body); if (body.categoryId && !(await getCategory(req.user.id, body.categoryId))) return res.status(400).json({ error: "Choose a valid category." }); const budget = await prisma.budget.create({ data: { ...body, startOn: body.startOn || new Date(), userId: req.user.id }, include: { category: true } }); res.status(201).json(budget); }));
  app.delete("/budgets/:id", authenticate, asyncRoute(async (req, res) => { const row = await prisma.budget.findFirst({ where: { id: req.params.id, userId: req.user.id } }); if (!row) return res.status(404).json({ error: "Budget not found." }); await prisma.budget.delete({ where: { id: row.id } }); res.status(204).end(); }));

  app.get("/recurring", authenticate, asyncRoute(async (req, res) => res.json(await prisma.recurringRule.findMany({ where: { userId: req.user.id }, include: { category: true }, orderBy: { nextRun: "asc" } }))));
  app.post("/recurring", authenticate, asyncRoute(async (req, res) => { const body = z.object({ amount: z.coerce.number().positive(), currency: currencyCode.default("INR"), categoryId: z.string().optional().nullable(), description: z.string().max(240).optional(), pattern: z.enum(["weekly", "monthly", "yearly"]).default("monthly"), nextRun: z.coerce.date().optional() }).parse(req.body); if (body.categoryId && !(await getCategory(req.user.id, body.categoryId))) return res.status(400).json({ error: "Choose a valid category." }); const rule = await prisma.recurringRule.create({ data: { ...body, nextRun: body.nextRun || new Date(), userId: req.user.id }, include: { category: true } }); res.status(201).json(rule); }));
  app.patch("/recurring/:id", authenticate, asyncRoute(async (req, res) => { const body = z.object({ active: z.boolean() }).parse(req.body); const found = await prisma.recurringRule.findFirst({ where: { id: req.params.id, userId: req.user.id } }); if (!found) return res.status(404).json({ error: "Recurring rule not found." }); res.json(await prisma.recurringRule.update({ where: { id: found.id }, data: body })); }));

  app.get("/reports/summary", authenticate, asyncRoute(async (req, res) => {
    const now = new Date(); const start = req.query.month ? new Date(`${req.query.month}-01T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), 1); const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    const txns = await prisma.transaction.findMany({ where: { userId: req.user.id, date: { gte: start, lt: end } }, include: { category: true }, orderBy: { date: "asc" } });
    const monthIncome = txns.reduce((s, t) => s + Math.max(0, Number(t.amountBase)), 0), monthSpend = txns.reduce((s, t) => s + Math.max(0, -Number(t.amountBase)), 0);
    const categoryMap = new Map(); const dailyMap = new Map();
    for (const t of txns) { if (Number(t.amountBase) < 0) { const name = t.category?.name || "Uncategorized"; categoryMap.set(name, (categoryMap.get(name) || 0) + -Number(t.amountBase)); } const day = t.date.toISOString().slice(0, 10); dailyMap.set(day, (dailyMap.get(day) || 0) + Number(t.amountBase)); }
    const budgets = await prisma.budget.findMany({ where: { userId: req.user.id }, include: { category: true } });
    res.json({ monthIncome, monthSpend, net: monthIncome - monthSpend, currency: (await prisma.user.findUnique({ where: { id: req.user.id }, select: { currency: true } }))?.currency || "INR", categories: [...categoryMap].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount), cashflow: [...dailyMap].map(([date, amount]) => ({ date, amount })), budgetAlerts: budgets.map(b => { const spent = txns.filter(t => (!b.categoryId || t.categoryId === b.categoryId) && Number(t.amountBase) < 0).reduce((s, t) => s - Number(t.amountBase), 0); return { id: b.id, name: b.category?.name || "Overall", amount: Number(b.amount), spent, percent: Number(b.amount) ? Math.round(spent / Number(b.amount) * 100) : 0 }; }).filter(b => b.percent >= 80) });
  }));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
  app.post("/import/csv", authenticate, upload.single("file"), asyncRoute(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Choose a CSV file to import." });
    const rows = parse(req.file.buffer, { columns: h => h.map(v => v.trim().toLowerCase()), skip_empty_lines: true, trim: true, bom: true, relax_column_count: true });
    if (rows.length > 5000) return res.status(413).json({ error: "CSV files can contain at most 5,000 transactions." });
    const prepared = [];
    for (const row of rows) { const amount = Number(row.amount || row.value); const date = new Date(row.date || row.transaction_date); if (!Number.isFinite(amount) || amount === 0 || Number.isNaN(date.valueOf())) continue; const description = String(row.description || row.memo || row.name || "Imported transaction").slice(0, 240); const type = String(row.type || row.kind || "").toLowerCase(); const income = type === "income" || type === "credit" || amount > 0; const currency = String(row.currency || "INR").toUpperCase(); const category = await inferCategory(req.user.id, description, income ? "income" : "expense"); prepared.push({ userId: req.user.id, amount: Math.abs(amount), amountBase: (await convert(req.user.id, Math.abs(amount), currency)) * (income ? 1 : -1), currency, description, date, source: "csv", categoryId: category?.id || null }); }
    if (prepared.length) await prisma.transaction.createMany({ data: prepared });
    res.json({ imported: prepared.length, skipped: rows.length - prepared.length });
  }));
  app.post("/import/ocr", authenticate, upload.single("image"), asyncRoute(async (_req, res) => res.json({ stub: true, lines: ["Cafe Coffee - 180.00 INR", "GST - 9.00 INR", "Total - 189.00 INR"], transaction: { amount: 189, currency: "INR", description: "Cafe Coffee", date: new Date().toISOString().slice(0, 10) } })));

  app.use((err, _req, res, _next) => {
    if (err instanceof z.ZodError) return res.status(400).json({ error: "Check the submitted details.", details: err.issues.map(i => ({ field: i.path.join("."), message: i.message })) });
    if (err?.code === "P2002") return res.status(409).json({ error: "That record already exists." });
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "Files must be 2 MB or smaller." : "Only one file can be uploaded at a time." });
    if (err?.name === "PrismaClientInitializationError") return res.status(503).json({ error: "The database is unavailable. Start PostgreSQL at localhost:5432, then try again." });
    console.error(err); return res.status(500).json({ error: "Something went wrong. Please try again." });
  });
  return app;
}
