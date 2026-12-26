-- Add TRIAL channel so user-claimed free trials leave persistent records in PaymentOrder
ALTER TYPE "PaymentChannel" ADD VALUE IF NOT EXISTS 'TRIAL';
