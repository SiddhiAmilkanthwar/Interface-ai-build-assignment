import { vi } from "vitest";

// Set test environment flags
process.env.AUTO_RESUME = "true";
process.env.NODE_ENV = "test";
process.env.BANK_URL = "http://localhost:3000";
process.env.BANK_USERNAME = "admin";
process.env.BANK_PASSWORD = "admin123";
