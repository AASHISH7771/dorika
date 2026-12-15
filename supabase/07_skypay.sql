-- ════════════════════════════════════════════════════════════════════
--  07 — SkyPay as a payment method
--
--  Run this once in Supabase → SQL Editor. Safe to re-run.
--
--  The orders.payment_method column is a Postgres enum, so the gateway
--  needs its own value before checkout can save a SkyPay order.
--  Everything else the gateway needs (payment_reference, paid_at,
--  paid_by) already exists from 04_payments.sql.
-- ════════════════════════════════════════════════════════════════════

alter type public.payment_method add value if not exists 'skypay';

-- Verify: should list cod, esewa, khalti, bank_transfer, skypay
select unnest(enum_range(null::public.payment_method)) as payment_method;
