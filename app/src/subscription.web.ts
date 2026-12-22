/** Web build: store purchases only work in the iPhone and Android app. */

export const ENTITLEMENT_ID = 'parent_pro';

export type MonthlyOffer = { priceString: string; freeTrialDays: number };

export function isBillingConfigured(): boolean {
  return false;
}

export async function prepareBilling(_appUserId: string): Promise<void> {
  throw new Error('BILLING_NOT_CONFIGURED');
}

export async function getMonthlyOffer(): Promise<MonthlyOffer | null> {
  return null;
}

export async function purchaseMonthly(_pkg: unknown): Promise<void> {
  throw new Error('BILLING_NOT_CONFIGURED');
}

export async function restorePurchases(): Promise<void> {
  throw new Error('BILLING_NOT_CONFIGURED');
}

export function isPurchaseCancelled(_err: unknown): boolean {
  return false;
}
