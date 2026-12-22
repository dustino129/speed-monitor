import { Platform } from 'react-native';
import Purchases, { PACKAGE_TYPE, type PurchasesPackage } from 'react-native-purchases';

/** RevenueCat entitlement that must be active to use the parent view. */
export const ENTITLEMENT_ID = process.env.EXPO_PUBLIC_RC_ENTITLEMENT || 'parent_pro';

export type MonthlyOffer = {
  package: PurchasesPackage;
  priceString: string;
  /** Days of free trial on the monthly product. 0 when there is no free trial. */
  freeTrialDays: number;
};

/** Reads the free trial length from the store product's introductory offer. */
function freeTrialDays(product: PurchasesPackage['product']): number {
  const intro = product.introPrice;
  if (!intro || intro.price !== 0) return 0;
  const units = Number(intro.periodNumberOfUnits) || 1;
  const unit = String(intro.periodUnit || intro.period || '').toUpperCase();
  if (unit.includes('DAY')) return units;
  if (unit.includes('WEEK')) return units * 7;
  if (unit.includes('MONTH')) return units * 30;
  return 0;
}

function apiKey(): string {
  return Platform.OS === 'ios'
    ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY || ''
    : process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY || '';
}

/** Public store key from RevenueCat. Set it at build time; it is not a secret. */
export function isBillingConfigured(): boolean {
  return Boolean(apiKey());
}

/** Connect RevenueCat to this parent account so webhooks can find the right user. */
export async function prepareBilling(appUserId: string): Promise<void> {
  const key = apiKey();
  if (!key) throw new Error('BILLING_NOT_CONFIGURED');
  if (!(await Purchases.isConfigured())) {
    Purchases.configure({ apiKey: key, appUserID: appUserId });
    return;
  }
  const currentId = await Purchases.getAppUserID();
  if (currentId !== appUserId) await Purchases.logIn(appUserId);
}

/** The monthly $4.99 package from the current RevenueCat offering. */
export async function getMonthlyOffer(): Promise<MonthlyOffer | null> {
  const offerings = await Purchases.getOfferings();
  const current = offerings.current;
  if (!current) return null;
  const pkg =
    current.availablePackages.find((item) => item.packageType === PACKAGE_TYPE.MONTHLY) ?? null;
  if (!pkg) return null;
  return {
    package: pkg,
    priceString: pkg.product.priceString,
    freeTrialDays: freeTrialDays(pkg.product),
  };
}

export async function purchaseMonthly(pkg: PurchasesPackage): Promise<void> {
  await Purchases.purchasePackage(pkg);
}

export async function restorePurchases(): Promise<void> {
  await Purchases.restorePurchases();
}

export function isPurchaseCancelled(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const value = err as { userCancelled?: boolean | null; code?: string };
  return (
    value.userCancelled === true ||
    value.code === Purchases.PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR
  );
}
