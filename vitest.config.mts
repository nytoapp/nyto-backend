import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Shared Prisma client + DB fixtures — avoid parallel disconnect races.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      JWT_SECRET: "test-jwt-secret",
      OTP_PEPPER: "test-otp-pepper",
      ALLOW_STUB_PAY: "true",
    },
  },
});
