import { Injectable } from '@nestjs/common';

const TTL_MS = 1000;

// Remembers, per instance, that a product had too little stock a moment ago, so a sold-out
// product costs no database round trip. Entries are short-lived because other instances can
// release stock this one never hears about; this instance forgets on its own releases.
@Injectable()
export class StockGate {
  private readonly known = new Map<string, { available: number; until: number }>();

  admits(key: string, quantity: number): boolean {
    const entry = this.known.get(key);
    if (!entry) return true;
    if (entry.until <= Date.now()) {
      this.known.delete(key);
      return true;
    }
    return quantity <= entry.available;
  }

  remember(key: string, available: number): void {
    this.known.set(key, { available, until: Date.now() + TTL_MS });
  }

  forget(key: string): void {
    this.known.delete(key);
  }
}
