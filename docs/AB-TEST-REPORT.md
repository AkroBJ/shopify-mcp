# A/B test report

A = upstream GeLi2001/shopify-mcp main @ c90faaf (v1.0.8)
B = this fork (all commits of this change set)

| Metric | A (baseline) | B (this fork) |
|---|---|---|
| Tools listed via MCP | 44 | 59 |
| Tools with description sent to client | 0 | 59 |
| Tools with safety annotations | 0 | 59 |
| Auth error returned as isError result | true | true |
| Contract runs (admin-2026-01) | 88 | 280 |
| Schema contract failures (admin-2026-01) | 0 | 9 |
| Deprecated fields/inputs used (admin-2026-01) | 4 | 0 |
| 'fields' responses with wrong keys (admin-2026-01) | 0 | 0 |
| Contract runs (admin-2026-10) | 88 | 280 |
| Schema contract failures (admin-2026-10) | 2 | 0 |
| Deprecated fields/inputs used (admin-2026-10) | 7 | 2 |
| 'fields' responses with wrong keys (admin-2026-10) | 0 | 0 |

## Auth error message

- A: Failed to fetch shop info: GraphQL Error (Code: 404): {"response":{"errors":"Not Found","status":404,"headers":{}},"request":{"query":"\n        #graphql\n\n   
- B: Failed to fetch shop info: Shopify API HTTP 404: Not Found

## A details (admin-2026-01)

- deprecated: create-customer: $input.addresses deprecated: Use the dedicated address mutations (`customerAddressCreate`, `customerAddressUpdate`, `cu
- deprecated: update-customer: The field Customer.emailMarketingConsent is deprecated. Use `defaultEmailAddress.marketingState`, `defaultEmailAddress.m
- deprecated: inventory-set-quantities: $input.ignoreCompareQuantity deprecated: Instead of opting out of quantity comparison checks by passing in `ignoreCompar
- deprecated: get-order-transactions: The field OrderTransaction.authorizationCode is deprecated. Use `paymentId` instead.

## A details (admin-2026-10)

- contract: inventory-set-quantities [full]: Variable "$input" got invalid value { reason: "test", name: "available", ignoreCompareQuantity: true, quantities: [[Object]] }; Field "ignor
- contract: inventory-set-quantities [minimal]: Variable "$input" got invalid value { reason: "test", name: "available", ignoreCompareQuantity: true, quantities: [[Object]] }; Field "ignor
- deprecated: manage-product-variants: $variants[0].barcode deprecated: Use `barcodes` instead.
- deprecated: create-customer: $input.addresses deprecated: Use the dedicated address mutations (`customerAddressCreate`, `customerAddressUpdate`, `cu
- deprecated: update-customer: The field Customer.emailMarketingConsent is deprecated. Use `defaultEmailAddress.marketingState`, `defaultEmailAddress.m
- deprecated: get-collections: The field Collection.ruleSet is deprecated. Use `sources` instead.
- deprecated: get-order-transactions: The field OrderTransaction.authorizationCode is deprecated. Use `paymentId` instead.
- deprecated: get-collection-by-id: The field Collection.ruleSet is deprecated. Use `sources` instead.
- deprecated: get-product-variants-detailed: The field ProductVariant.barcode is deprecated. Use `barcodes` instead.

## B details (admin-2026-01)

- contract: manage-product-variants [full]: Variable "$variants" got invalid value { id: "gid://shopify/Product/1234567890123", price: "10.00", compareAtPrice: "10.00", barcodes: [[Obj
- contract: get-product-variants-detailed [full]: Cannot query field "barcodes" on type "ProductVariant". Did you mean "barcode" or "taxCode"?
- contract: get-product-variants-detailed [minimal]: Cannot query field "barcodes" on type "ProductVariant". Did you mean "barcode" or "taxCode"?
- contract: get-product-variants-detailed [fields:barcodes]: Cannot query field "barcodes" on type "ProductVariant". Did you mean "barcode" or "taxCode"?
- contract: run-shopifyql-query [full]: Cannot query field "parseWarnings" on type "ShopifyqlQueryResponse". Did you mean "parseErrors"?
- contract: run-shopifyql-query [minimal]: Cannot query field "parseWarnings" on type "ShopifyqlQueryResponse". Did you mean "parseErrors"?
- contract: search-product-variants [full]: Cannot query field "barcodes" on type "ProductVariant". Did you mean "barcode" or "taxCode"?
- contract: search-product-variants [minimal]: Cannot query field "barcodes" on type "ProductVariant". Did you mean "barcode" or "taxCode"?
- contract: manage-collection [full]: Unknown type "CollectionCreateInput". Did you mean "CollectionDeleteInput", "CollectionRuleInput", "CollectionRuleSetInput", "OptionCreateIn

## B details (admin-2026-10)

- deprecated: get-collections: The field Collection.ruleSet is deprecated. Use `sources` instead.
- deprecated: get-collection-by-id: The field Collection.ruleSet is deprecated. Use `sources` instead.

## Intermediate state: upstream PR #14 merged as-is (commit c552fd5)

PR #14 introduced the `fields` parameter. Run against the 2026-10 schema it
returned the raw GraphQL key instead of the requested field name in 22
cases (e.g. `fields: ["financialStatus"]` returned `displayFinancialStatus`,
`totalPrice` returned `totalPriceSet`, `email` returned
`defaultEmailAddress`), and `inventory-set-quantities` was rejected by the
schema. Both are fixed in B (0 cases).

## How to reproduce

```bash
# A: upstream baseline, B: this checkout (both built with `npm run build`)
node scripts/update-schema.mjs 2026-01   # optional: older schema fixture
node scripts/ab-compare.mjs <A-dir> . test/fixtures/admin-2026-01.graphql.gz test/fixtures/admin-2026-10.graphql.gz docs/AB-TEST-REPORT.md
```

Note: B targets API 2026-10 (default). The 2026-01 failures in B are fields
and inputs that only exist from 2026-04/2026-10 on (`ProductVariant.barcodes`,
`ShopifyqlQueryResponse.parseWarnings`, the new collection inputs); the
server warns at startup when an older SHOPIFY_API_VERSION is configured.
B was also run against the 2027-01 release candidate schema: 0 contract
failures.
