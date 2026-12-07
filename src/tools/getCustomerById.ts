import type { GraphQLClient } from "../lib/shopifyClient.js";
import { z } from "zod";
import { handleToolError, edgesToNodes } from "../lib/toolUtils.js";
import { defineProjection } from "../lib/projection.js";

/** Selectable fields for customer-by-id */
const customerByIdProjection = defineProjection({
  id: "id",
  firstName: "firstName",
  lastName: "lastName",
  email: "defaultEmailAddress { emailAddress }",
  phone: "defaultPhoneNumber { phoneNumber }",
  createdAt: "createdAt",
  updatedAt: "updatedAt",
  tags: "tags",
  note: "note",
  taxExempt: "taxExempt",
  defaultAddress: "defaultAddress { id address1 address2 city provinceCode zip country phone }",
  addresses: "addressesV2(first: 10) { edges { node { id address1 address2 city provinceCode zip country phone } } }",
  amountSpent: "amountSpent { amount currencyCode }",
  numberOfOrders: "numberOfOrders",
  metafields: "metafields(first: 10) { edges { node { id namespace key value } } }",
});

// Input schema for getting a customer by ID
const GetCustomerByIdInputSchema = z.object({
  id: z.string().regex(/^(gid:\/\/shopify\/Customer\/)?\d+$/, "Customer ID must be numeric or a Customer GID").describe("Customer ID: numeric (e.g. 7832529321) or GID (gid://shopify/Customer/7832529321)"),
  fields: customerByIdProjection.fieldsParam({ noun: "customer" }),
});

type GetCustomerByIdInput = z.infer<typeof GetCustomerByIdInputSchema>;

// Will be initialized in index.ts
let shopifyClient: GraphQLClient;

const getCustomerById = {
  name: "get-customer-by-id",
  description: "Get a single customer by ID. Supports field selection via 'fields' to reduce response size.",
  schema: GetCustomerByIdInputSchema,

  // Add initialize method to set up the GraphQL client
  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetCustomerByIdInput) => {
    try {
      const { id, fields } = input;

      // Convert numeric ID to GID format
      const customerGid = id.startsWith("gid://") ? id : `gid://shopify/Customer/${id}`;

      const query = `
        query GetCustomerById($id: ID!) {
          customer(id: $id) {
            ${customerByIdProjection.selection(fields)}
          }
        }
      `;

      const variables = {
        id: customerGid
      };

      const data = (await shopifyClient.request(query, variables)) as {
        customer: any;
      };

      if (!data.customer) {
        throw new Error(`Customer with ID ${id} not found`);
      }

      const customer = data.customer;

      // When custom fields are specified, return raw nodes (run edgesToNodes on connection fields)
      if (fields) {
        const result: any = customerByIdProjection.normalize(customer);
        if ("email" in result) result.email = result.email?.emailAddress ?? null;
        if ("phone" in result) result.phone = result.phone?.phoneNumber ?? null;
        return { customer: result };
      }

      // Default: full formatting
      const metafields = customer.metafields
        ? edgesToNodes(customer.metafields)
        : [];
      const addresses = customer.addressesV2
        ? edgesToNodes(customer.addressesV2)
        : [];

      return {
        customer: {
          id: customer.id,
          firstName: customer.firstName,
          lastName: customer.lastName,
          email: customer.defaultEmailAddress?.emailAddress || null,
          phone: customer.defaultPhoneNumber?.phoneNumber || null,
          createdAt: customer.createdAt,
          updatedAt: customer.updatedAt,
          tags: customer.tags,
          note: customer.note,
          taxExempt: customer.taxExempt,
          defaultAddress: customer.defaultAddress,
          addresses,
          amountSpent: customer.amountSpent,
          numberOfOrders: customer.numberOfOrders,
          metafields
        }
      };
    } catch (error) {
      handleToolError("fetch customer", error);
    }
  }
};

export { getCustomerById };
