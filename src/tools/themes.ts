import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, edgesToNodes, handleToolError } from "../lib/toolUtils.js";

// Theme tools (Shopify MCP "set up and customize a theme"). Requires the
// read_themes / write_themes scopes. Writing to the live (MAIN) theme is
// refused unless explicitly allowed, so changes go to an unpublished copy.

let readClient: GraphQLClient;
let filesClient: GraphQLClient;
let writeClient: GraphQLClient;

const GetThemesInputSchema = z.object({
  roles: z
    .array(z.enum(["MAIN", "UNPUBLISHED", "DEVELOPMENT", "DEMO", "ARCHIVED", "LOCKED"]))
    .optional()
    .describe("Filter by role, e.g. ['MAIN'] for the live theme"),
});

const getThemes = {
  name: "get-themes",
  description: "List the store's themes with ID, name and role (MAIN = live theme).",
  schema: GetThemesInputSchema,

  initialize(client: GraphQLClient) {
    readClient = client;
  },

  execute: async (input: z.infer<typeof GetThemesInputSchema>) => {
    try {
      const query = gql`
        #graphql

        query GetThemes($roles: [ThemeRole!]) {
          themes(first: 50, roles: $roles) {
            edges {
              node {
                id
                name
                role
                processing
                createdAt
                updatedAt
              }
            }
          }
        }
      `;
      const data = (await readClient.request(query, { roles: input.roles })) as any;
      return { themes: edgesToNodes(data.themes) };
    } catch (error) {
      handleToolError("fetch themes", error);
    }
  },
};

const GetThemeFilesInputSchema = z.object({
  themeId: z.string().min(1).describe("Theme GID from get-themes"),
  filenames: z
    .array(z.string())
    .optional()
    .describe("File names or glob patterns, e.g. ['templates/product.json', 'sections/*.liquid']. Omit to list files."),
  includeContent: z.boolean().default(true).describe("Return file contents (text files) — set false to only list"),
  limit: z.number().min(1).max(250).default(50),
  after: z.string().optional().describe("Cursor for the next page (pageInfo.endCursor)"),
});

const getThemeFiles = {
  name: "get-theme-files",
  description: "List theme files or read their contents (Liquid, JSON, CSS, JS). Use filenames to select files.",
  schema: GetThemeFilesInputSchema,

  initialize(client: GraphQLClient) {
    filesClient = client;
  },

  execute: async (input: z.infer<typeof GetThemeFilesInputSchema>) => {
    try {
      const body = input.includeContent
        ? `body {
             __typename
             ... on OnlineStoreThemeFileBodyText { content }
             ... on OnlineStoreThemeFileBodyUrl { url }
           }`
        : "";
      const query = `
        query GetThemeFiles($id: ID!, $filenames: [String!], $first: Int, $after: String) {
          theme(id: $id) {
            id
            name
            role
            files(filenames: $filenames, first: $first, after: $after) {
              nodes {
                filename
                size
                contentType
                checksumMd5
                updatedAt
                ${body}
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      `;
      const data = (await filesClient.request(query, {
        id: input.themeId,
        filenames: input.filenames,
        first: input.limit,
        after: input.after,
      })) as any;
      if (!data.theme) throw new Error(`Theme not found: ${input.themeId}`);
      const files = data.theme.files.nodes.map((f: any) => {
        const { body: fileBody, ...rest } = f;
        if (!fileBody) return rest;
        if (fileBody.__typename === "OnlineStoreThemeFileBodyText") return { ...rest, content: fileBody.content };
        if (fileBody.__typename === "OnlineStoreThemeFileBodyUrl") return { ...rest, url: fileBody.url };
        return { ...rest, content: null, note: "binary file (base64 not returned)" };
      });
      return {
        theme: { id: data.theme.id, name: data.theme.name, role: data.theme.role },
        files,
        pageInfo: data.theme.files.pageInfo,
      };
    } catch (error) {
      handleToolError("fetch theme files", error);
    }
  },
};

const UpsertThemeFilesInputSchema = z.object({
  themeId: z.string().min(1).describe("Theme GID from get-themes"),
  files: z
    .array(
      z.object({
        filename: z.string().min(1).describe("Path in the theme, e.g. 'sections/custom-banner.liquid'"),
        content: z.string().describe("Full file content (text)"),
      }),
    )
    .min(1)
    .max(50),
  allowLiveTheme: z
    .boolean()
    .default(false)
    .describe("Required to write to the live (MAIN) theme. Prefer editing an unpublished copy."),
});

const upsertThemeFiles = {
  name: "upsert-theme-files",
  description:
    "Create or overwrite theme files (Liquid, JSON, CSS, JS). Refuses the live theme unless allowLiveTheme is true. " +
    "Always confirm with the user before writing.",
  schema: UpsertThemeFilesInputSchema,

  initialize(client: GraphQLClient) {
    writeClient = client;
  },

  execute: async (input: z.infer<typeof UpsertThemeFilesInputSchema>) => {
    try {
      const roleQuery = gql`
        #graphql

        query ThemeRole($id: ID!) {
          theme(id: $id) {
            id
            role
          }
        }
      `;
      const roleData = (await writeClient.request(roleQuery, { id: input.themeId })) as any;
      if (!roleData.theme) throw new Error(`Theme not found: ${input.themeId}`);
      if (roleData.theme.role === "MAIN" && !input.allowLiveTheme) {
        throw new Error(
          "This is the live (MAIN) theme. Edit an unpublished copy, or set allowLiveTheme: true after the user confirmed.",
        );
      }

      const mutation = gql`
        #graphql

        mutation themeFilesUpsert($themeId: ID!, $files: [OnlineStoreThemeFilesUpsertFileInput!]!) {
          themeFilesUpsert(themeId: $themeId, files: $files) {
            upsertedThemeFiles {
              filename
            }
            userErrors {
              field
              message
            }
          }
        }
      `;
      const data = (await writeClient.request(mutation, {
        themeId: input.themeId,
        files: input.files.map((f) => ({
          filename: f.filename,
          body: { type: "TEXT", value: f.content },
        })),
      })) as any;
      checkUserErrors(data.themeFilesUpsert.userErrors, "upsert theme files");
      return { upserted: data.themeFilesUpsert.upsertedThemeFiles.map((f: any) => f.filename) };
    } catch (error) {
      handleToolError("upsert theme files", error);
    }
  },
};

export { getThemes, getThemeFiles, upsertThemeFiles };
