import {
	GenerationRunner,
	type GenerationRunnerOptions,
} from "../generation/runner.ts";
import { createOperations, type Operations } from "./operations.ts";

// A runner and the operations that use it, made from the same options.
export function runnerWithOperations(
	options: GenerationRunnerOptions,
): Operations & { runner: GenerationRunner } {
	const runner = new GenerationRunner(options);
	const events = options.events ?? { publish: () => {} };
	return { ...createOperations({ ...options, events, runner }), runner };
}
