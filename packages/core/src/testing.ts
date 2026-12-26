// Only the names that the server's tests and the E2E tests use, and the server
// itself does not.

export {
	CHATGPT_AUTHORIZE_URL,
	CHATGPT_JWKS_URL,
	CHATGPT_REVOKE_URL,
	CHATGPT_TOKEN_URL,
} from "./chatgpt/oauth-client.ts";

export type { ChatGptAuthSource } from "./config/providers.ts";

export { TITLE_REQUEST } from "./context/title-request.ts";
export { loadTokenCounter } from "./context/token-counter.ts";

export { DataDirInUseError } from "./data-dir-lock.ts";

export { backupDatabase } from "./db/backup.ts";
export { putBlob, UPLOADED_BLOB_GRACE_MS } from "./db/blobs.ts";
export {
	createConversation,
	getConversation,
	markConversationSeen,
	softDeleteConversation,
	updateConversation,
} from "./db/conversations.ts";
export { migrateDatabase, openMemoryDatabase } from "./db/database.ts";
export {
	appendResponseChunks,
	saveRequestBody,
} from "./db/generation-records.ts";
export {
	type CreateGenerationInput,
	createGeneration,
	getGeneration,
	updateGeneration,
} from "./db/generations.ts";
export { addMessage, getMessage, listSiblings } from "./db/messages.ts";
export { createProject, trashProject } from "./db/projects.ts";
export {
	migrationsBefore,
	saveTestLlmCall,
	saveTestToolRuns,
} from "./db/test-helpers.ts";

export {
	type MockLlm,
	MockLlmStream,
	mockLlm,
	settle,
	withStatus,
} from "./generation/test-helpers.ts";

export type { UnusedBlobs } from "./operations/unused-blobs.ts";

export { createTextProjectDocument } from "./projects/documents.ts";
export type { DocumentErrorCode } from "./projects/errors.ts";

export { kagiSearchTool } from "./tools/kagi-search/kagi-search.ts";
export {
	createToolRegistry,
	optionsJsonSchema,
	type ToolRegistry,
} from "./tools/registry.ts";
export { defineTool, type ToolFetch } from "./tools/types.ts";
export { pdfBytes } from "./tools/web-fetch/fixtures.ts";
export {
	createGuardedFetch,
	type GuardedFetch,
} from "./tools/web-fetch/guarded-fetch.ts";
export { webFetchTool } from "./tools/web-fetch/web-fetch.ts";
export { webSearchTool } from "./tools/web-search.ts";
