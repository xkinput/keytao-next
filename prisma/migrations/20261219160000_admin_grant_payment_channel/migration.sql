-- Add ADMIN_GRANT channel so admin manual grants and revocations leave persistent records in PaymentOrder
ALTER TYPE "PaymentChannel" ADD VALUE IF NOT EXISTS 'ADMIN_GRANT';
