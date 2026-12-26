import { Conversations } from "./conversations.ts";
import { Projects, type ProjectsOptions } from "./projects.ts";

export type Operations = {
	conversations: Conversations;
	projects: Projects;
};

export function createOperations(options: ProjectsOptions): Operations {
	return {
		conversations: new Conversations(options),
		projects: new Projects(options),
	};
}
