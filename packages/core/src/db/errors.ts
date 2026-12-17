export type RepositoryErrorCode =
	| "not_found"
	| "invalid_cursor"
	| "invalid_query"
	| "invalid_reference"
	| "invalid_aside"
	| "immutable"
	| "not_deleted"
	| "project_deleted";

export class RepositoryError extends Error {
	readonly code: RepositoryErrorCode;

	constructor(code: RepositoryErrorCode, message: string) {
		super(message);
		this.name = "RepositoryError";
		this.code = code;
	}
}
