import { z } from 'zod';

// Money is always integer minor units (paise) to avoid floating-point rounding.
export const amountMinorSchema = z.int().positive();
export const currencySchema = z.literal('INR');

export type Currency = z.infer<typeof currencySchema>;
