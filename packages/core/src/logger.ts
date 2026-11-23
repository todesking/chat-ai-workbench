export type Logger = { warn(message: string): void };

export const consoleLogger: Logger = {
	warn: (message) => console.warn(message),
};
