import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, handleToolError, edgesToNodes } from "../lib/toolUtils.js";
import { shippingAddressSchema } from "../lib/formatters.js";

// Input schema for creating a customer
const CreateCustomerInputSchema = z.object({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  tags: z.array(z.string()).optional(),
  note: z.string().optional(),
  taxExempt: z.boolean().optional(),
  metafields: z
    .array(
      z.object({
        namespace: z.string(),
        key: z.string(),
        value: z.string(),
        type: z.string().optional()
      })
    )
    .optional(),
  addresses: z
    .array(shippingAddressSchema)
    .optional()
    .describe("Addresses to add after the customer is created. The first one becomes the default address."),
});

type CreateCustomerInput = z.infer<typeof CreateCustomerInputSchema>;

// Will be initialized in index.ts
let shopifyClient: GraphQLClient;

const ADDRESS_CREATE = gql`
  #graphql

  mutation customerAddressCreate($customerId: ID!, $address: MailingAddressInput!, $setAsDefault: Boolean) {
    customerAddressCreate(customerId: $customerId, address: $address, setAsDefault: $setAsDefault) {
      address {
        id
        address1
        address2
        city
        provinceCode
        zip
        country
        phone
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const createCustomer = {
  name: "create-customer",
  description: "Create a customer with name, email, phone, tags, note, tax exemption, metafields and addresses (first address becomes the default).",
  schema: CreateCustomerInputSchema,

  // Add initialize method to set up the GraphQL client
  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: CreateCustomerInput) => {
    try {
      const query = gql`
        #graphql

        mutation customerCreate($input: CustomerInput!) {
          customerCreate(input: $input) {
            customer {
              id
              firstName
              lastName
              defaultEmailAddress {
                emailAddress
              }
              defaultPhoneNumber {
                phoneNumber
              }
              tags
              note
              taxExempt
              createdAt
              updatedAt
              defaultAddress {
                address1
                address2
                city
                provinceCode
                zip
                country
                phone
              }
              addressesV2(first: 10) {
                edges {
                  node {
                    address1
                    address2
                    city
                    provinceCode
                    zip
                    country
                    phone
                  }
                }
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

      // CustomerInput.addresses is deprecated: create the customer first and
      // add addresses with customerAddressCreate afterwards.
      const { addresses: addressInputs, ...customerInput } = input;
      const variables = { input: customerInput };

      const data = (await shopifyClient.request(query, variables)) as {
        customerCreate: {
          customer: any;
          userErrors: Array<{
            field: string;
            message: string;
          }>;
        };
      };

      checkUserErrors(data.customerCreate.userErrors, "create customer");

      // Format and return the created customer
      const customer = data.customerCreate.customer;

      // Format metafields if they exist
      const metafields =
        customer.metafields?.edges.map((edge: any) => edge.node) || [];
      const addresses: unknown[] = customer.addressesV2
        ? edgesToNodes(customer.addressesV2)
        : [];

      const addressErrors: string[] = [];
      for (const [index, address] of (addressInputs ?? []).entries()) {
        const addrData = (await shopifyClient.request(ADDRESS_CREATE, {
          customerId: customer.id,
          address,
          setAsDefault: index === 0,
        })) as {
          customerAddressCreate: {
            address: unknown;
            userErrors: Array<{ field: string[] | string; message: string }>;
          };
        };
        const errs = addrData.customerAddressCreate.userErrors;
        if (errs.length > 0) {
          addressErrors.push(`address ${index + 1}: ${errs.map((e) => e.message).join(", ")}`);
        } else if (addrData.customerAddressCreate.address) {
          addresses.push(addrData.customerAddressCreate.address);
        }
      }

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
          createdAt: customer.createdAt,
          updatedAt: customer.updatedAt,
          // The first created address is the default (set via customerAddressCreate)
          defaultAddress: customer.defaultAddress ?? (addressInputs?.length ? addresses[0] ?? null : null),
          addresses,
          metafields
        },
        // The customer exists even if an address was rejected.
        ...(addressErrors.length > 0 && { addressErrors }),
      };
    } catch (error) {
      handleToolError("create customer", error);
    }
  }
};

export { createCustomer };
