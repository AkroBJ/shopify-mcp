import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, handleToolError } from "../lib/toolUtils.js";

// Input schema for updating a customer
const UpdateCustomerInputSchema = z.object({
  id: z
    .string()
    .regex(/^(gid:\/\/shopify\/Customer\/)?\d+$/, "Customer ID must be numeric or a Customer GID")
    .describe("Customer ID: numeric (e.g. 7832529321) or GID (gid://shopify/Customer/7832529321)"),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  tags: z.array(z.string()).optional(),
  note: z.string().optional(),
  emailMarketingConsent: z
    .object({
      marketingState: z
        .enum(["SUBSCRIBED", "UNSUBSCRIBED", "PENDING"])
        .describe("New consent state (Shopify rejects NOT_SUBSCRIBED as input)"),
      consentUpdatedAt: z.string().optional(),
      marketingOptInLevel: z.enum(["SINGLE_OPT_IN", "CONFIRMED_OPT_IN", "UNKNOWN"]).optional()
    })
    .optional(),
  taxExempt: z.boolean().optional(),
  metafields: z
    .array(
      z.object({
        id: z.string().optional().describe("Metafield GID to update an existing metafield. Omit to create/upsert by namespace+key."),
        namespace: z.string().optional().describe("Metafield namespace (required when creating without id)"),
        key: z.string().optional().describe("Metafield key (required when creating without id)"),
        value: z.string().describe("The value to set"),
        type: z.string().optional().describe("Metafield type (e.g. 'single_line_text_field'). Required whenever namespace+key is used without a metafield definition, also when the metafield already exists; not needed with 'id'.")
      })
    )
    .optional()
    .describe(
      "Metafields to create or update inline. Pass 'id' to update existing, or 'namespace'+'key' to upsert. " +
      "For standalone metafield operations, prefer the set-metafields tool instead."
    )
});

type UpdateCustomerInput = z.infer<typeof UpdateCustomerInputSchema>;

// Will be initialized in index.ts
let shopifyClient: GraphQLClient;

const CONSENT_UPDATE = gql`
  #graphql

  mutation customerEmailMarketingConsentUpdate($input: CustomerEmailMarketingConsentUpdateInput!) {
    customerEmailMarketingConsentUpdate(input: $input) {
      customer {
        id
        defaultEmailAddress {
          emailAddress
          marketingState
          marketingOptInLevel
          marketingUpdatedAt
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const updateCustomer = {
  name: "update-customer",
  description: "Update a customer's name, email, phone, tags, note, tax exemption, email marketing consent and metafields.",
  schema: UpdateCustomerInputSchema,

  // Add initialize method to set up the GraphQL client
  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: UpdateCustomerInput) => {
    try {
      // customerUpdate rejects emailMarketingConsent; it needs its own mutation
      const { id, emailMarketingConsent, ...customerFields } = input;

      // Accept numeric IDs and GIDs
      const customerGid = id.startsWith("gid://") ? id : `gid://shopify/Customer/${id}`;

      const query = gql`
        #graphql

        mutation customerUpdate($input: CustomerInput!) {
          customerUpdate(input: $input) {
            customer {
              id
              firstName
              lastName
              defaultPhoneNumber {
                phoneNumber
              }
              tags
              note
              taxExempt
              defaultEmailAddress {
                emailAddress
                marketingState
                marketingOptInLevel
                marketingUpdatedAt
              }
              metafields(first: 10) {
                edges {
                  node {
                    id
                    namespace
                    key
                    value
                  }
                }
              }
            }
            userErrors {
              field
              message
            }
          }
        }
      `;

      const variables = {
        input: {
          id: customerGid,
          ...customerFields
        }
      };

      const data = (await shopifyClient.request(query, variables)) as {
        customerUpdate: {
          customer: any;
          userErrors: Array<{
            field: string;
            message: string;
          }>;
        };
      };

      checkUserErrors(data.customerUpdate.userErrors, "update customer");

      // Format and return the updated customer
      const customer = data.customerUpdate.customer;

      if (emailMarketingConsent) {
        const consentData = (await shopifyClient.request(CONSENT_UPDATE, {
          input: {
            customerId: customerGid,
            emailMarketingConsent: {
              marketingState: emailMarketingConsent.marketingState,
              ...(emailMarketingConsent.marketingOptInLevel && {
                marketingOptInLevel: emailMarketingConsent.marketingOptInLevel,
              }),
              ...(emailMarketingConsent.consentUpdatedAt && {
                consentUpdatedAt: emailMarketingConsent.consentUpdatedAt,
              }),
            },
          },
        })) as {
          customerEmailMarketingConsentUpdate: {
            customer: { defaultEmailAddress: any } | null;
            userErrors: Array<{ field: string; message: string }>;
          };
        };
        checkUserErrors(
          consentData.customerEmailMarketingConsentUpdate.userErrors,
          "update email marketing consent",
        );
        const updated = consentData.customerEmailMarketingConsentUpdate.customer?.defaultEmailAddress;
        if (updated) customer.defaultEmailAddress = { ...customer.defaultEmailAddress, ...updated };
      }

      // Format metafields if they exist
      const metafields =
        customer.metafields?.edges.map((edge: any) => edge.node) || [];

      return {
        customer: {
          id: customer.id,
          firstName: customer.firstName,
          lastName: customer.lastName,
          email: customer.defaultEmailAddress?.emailAddress || null,
          phone: customer.defaultPhoneNumber?.phoneNumber || null,
          tags: customer.tags,
          note: customer.note,
          taxExempt: customer.taxExempt,
          emailMarketingConsent: customer.defaultEmailAddress
            ? {
                marketingState: customer.defaultEmailAddress.marketingState,
                marketingOptInLevel: customer.defaultEmailAddress.marketingOptInLevel,
                consentUpdatedAt: customer.defaultEmailAddress.marketingUpdatedAt,
              }
            : null,
          metafields
        }
      };
    } catch (error) {
      handleToolError("update customer", error);
    }
  }
};

export { updateCustomer };
