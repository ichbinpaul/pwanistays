-- Add cancellation and refund tracking to existing bookings without changing
-- existing booking rows or their current statuses.
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS cancelled_at date,
  ADD COLUMN IF NOT EXISTS cancellation_reason text,
  ADD COLUMN IF NOT EXISTS refund_status text,
  ADD COLUMN IF NOT EXISTS refund_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS refund_date date;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_refund_amount_nonnegative
    CHECK (refund_amount IS NULL OR refund_amount >= 0);

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_refund_status_valid
    CHECK (refund_status IS NULL OR refund_status IN ('Not due','Pending','Partial','Issued','No refund'));
