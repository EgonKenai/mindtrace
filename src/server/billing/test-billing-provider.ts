import "server-only";

import {
  chinaUserEntitlementsSchema,
  type BillingProvider,
  type ChinaUserEntitlements,
} from "@/lib/validation/china-reports-billing";
import {
  userScopeSchema,
  type UserScope,
} from "@/server/data/contracts/shared";

export interface EntitlementsReader {
  getEntitlements(scope: UserScope): Promise<ChinaUserEntitlements | null>;
}

/**
 * First-version test BillingProvider that only reads server-side entitlements.
 * Never grants entitlements itself and never exposes payment secrets; future real
 * payment providers can replace this adapter without changing report services.
 */
export class TestBillingProvider implements BillingProvider {
  readonly providerName = "test" as const;

  constructor(private readonly reader: EntitlementsReader) {}

  async getEntitlements(
    scope: UserScope,
  ): Promise<ChinaUserEntitlements | null> {
    const owner = userScopeSchema.parse(scope);
    const entitlements = await this.reader.getEntitlements(owner);
    if (!entitlements) {
      return null;
    }
    return chinaUserEntitlementsSchema.parse(entitlements);
  }
}

export function createTestBillingProvider(
  reader: EntitlementsReader,
): BillingProvider {
  return new TestBillingProvider(reader);
}
