import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { suggestCategory } from "./categorize.js";

function mockPrisma() {
  const users = [];
  return { users,
    user: { findUnique: vi.fn(async ({ where }) => users.find(u => u.email === where.email || u.id === where.id) || null), create: vi.fn(async ({ data }) => { const user = { id: "user_1", ...data, currency: data.currency || "INR", name: data.name || null }; users.push(user); return user; }), update: vi.fn(async ({ where, data }) => { const user = users.find(u => u.id === where.id); Object.assign(user, data); return user; }) },
    category: { createMany: vi.fn(async () => ({})), findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null), create: vi.fn(async ({ data }) => ({ id: "cat_1", ...data })) },
    transaction: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) }, budget: { findMany: vi.fn(async () => []) }, recurringRule: { findMany: vi.fn(async () => []) }
  };
}

describe("expense API", () => {
  it("registers a user with hashed credentials and returns a token", async () => {
    const prisma = mockPrisma(); const app = createApp(prisma, { jwtSecret: "test-secret" });
    const response = await request(app).post("/auth/register").send({ email: "hello@example.com", password: "longpassword", name: "Taylor" });
    expect(response.status).toBe(201); expect(response.body.token).toBeTruthy(); expect(response.body.user.email).toBe("hello@example.com");
    expect(prisma.users[0].password).not.toBe("longpassword"); expect(prisma.category.createMany).toHaveBeenCalledOnce();
  });
  it("rejects invalid registration and unauthenticated private requests", async () => {
    const app = createApp(mockPrisma(), { jwtSecret: "test-secret" });
    expect((await request(app).post("/auth/register").send({ email: "nope", password: "tiny" })).status).toBe(400);
    expect((await request(app).get("/transactions")).status).toBe(401);
  });
  it("explains when the database is unavailable", async () => {
    const prisma = mockPrisma();
    prisma.user.findUnique.mockRejectedValue(Object.assign(new Error("db unavailable"), { name: "PrismaClientInitializationError" }));
    const app = createApp(prisma, { jwtSecret: "test-secret" });
    const response = await request(app).post("/auth/login").send({ email: "hello@example.com", password: "longpassword" });
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/Start PostgreSQL at localhost:5432/);
  });
  it("suggests categories from merchant keywords", () => {
    expect(suggestCategory("Swiggy dinner")).toBe("Food & dining");
    expect(suggestCategory("some new merchant")).toBeNull();
  });
});
